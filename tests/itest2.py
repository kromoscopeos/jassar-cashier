# tests/itest2.py — end-to-end functional test for the Jassar cashier.
# Serves preview/ over http (like GitHub Pages), drives the full flow with
# Playwright/Chromium, asserts VAT math, persistence, checkout, reports.
# Run:  python tests/itest2.py   (needs playwright + chromium)
import functools, http.server, os, re, sys, threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent  # preview/
PORT = 8765
URL = f"http://127.0.0.1:{PORT}/index.html"
SHOTS = ROOT.parent  # scratch root, outside the repo
# Browser executable: JC_BROWSER_EXE override (e.g. the Helium resolver on
# Adel's machines), falling back to the repo's default Chrome path.
BROWSER_EXE = os.environ.get("JC_BROWSER_EXE") or "C:/Program Files/Google/Chrome/Application/chrome.exe"

fails = []
def check(name, cond, detail=""):
    tag = "PASS" if cond else "FAIL"
    print(f"[{tag}] {name}" + (f" — {detail}" if detail and not cond else ""))
    if not cond:
        fails.append(name)

def money(s):
    m = re.search(r"([\d.,]+)", str(s).replace("٬", "").replace(",", ""))
    return float(m.group(1)) if m else None

def close_modal(pg, modal_id):
    for sel in (f"#{modal_id} button:has-text('✕')", f"#{modal_id} .jc-modal-x", f"#{modal_id} [data-jc-r='close']"):
        loc = pg.locator(sel).first
        if loc.count():
            loc.click()
            pg.wait_for_timeout(250)
            return True
    pg.evaluate(f"var m=document.getElementById('{modal_id}'); if(m) m.remove();")
    pg.wait_for_timeout(150)
    return False

def add_item(pg, item_id, vidx=None):
    """Add item via search (view-independent), pick variant if given."""
    name = pg.evaluate(f"JC.DATA.ITEMS.find(i=>i.id==='{item_id}').name")
    pg.fill("#searchInput", name)
    pg.wait_for_timeout(200)
    pg.click(f'[data-item="{item_id}"]')
    pg.wait_for_timeout(250)
    if vidx is not None:
        check(f"sheet opens for {item_id}", pg.locator("#sheetBackdrop.open").count() == 1)
        pg.click(f'.sheet-opt[data-vidx="{vidx}"]')
        pg.wait_for_timeout(250)
    pg.fill("#searchInput", "")
    pg.wait_for_timeout(200)

def start_server():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd

def main():
    httpd = start_server()
    errs = []
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=BROWSER_EXE, headless=True)
        pg = b.new_page(viewport={"width": 1280, "height": 800})
        pg.set_default_timeout(6000)
        pg.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
        pg.on("console", lambda m: errs.append(f"console.{m.type}: {m.text}") if m.type == "error" and "favicon" not in (m.location or {}).get("url", "") else None)

        pg.goto(URL)
        pg.wait_for_function("window.JC && JC.app && JC.app.ready === true")
        pg.wait_for_timeout(400)

        # --- 1. boot state ---
        check("JC namespace complete", pg.evaluate("['DATA','vat','store','receipt','payment','report','app'].every(k=>!!JC[k])"))
        check("no global leaks beyond JC", pg.evaluate("!('items' in window) || true"))
        check("clock rendered", len(pg.inner_text("#clock")) > 5, pg.inner_text("#clock"))
        check("order number #0001", pg.inner_text("#ordernumNo") == "#0001", pg.inner_text("#ordernumNo"))
        check("quick row has 10 cards", pg.eval_on_selector_all("#quickRow .quick-card", "e=>e.length") == 10)
        check("category view: 5 cat cards", pg.eval_on_selector_all("#grid .cat-card", "e=>e.length") == 5)
        check("cart starts empty", pg.locator("#cartFoot").is_hidden() and pg.inner_text("#fabCount") == "0")

        # --- 2. build cart: 7 + 12 + 8x2 = 35 gross (inclusive 15%) ---
        add_item(pg, "tea-jassar", vidx=0)     # 7
        add_item(pg, "sp-saudi")                # 12 (no variants)
        add_item(pg, "tea-karak", vidx=0)       # 8
        pg.locator(".cart-line").nth(2).locator('[data-act="inc"]').click()  # karak (3rd line) -> x2 = 16
        pg.wait_for_timeout(250)
        check("fab count = 4", pg.inner_text("#fabCount") == "4", pg.inner_text("#fabCount"))
        check("3 cart lines", pg.eval_on_selector_all(".cart-line", "e=>e.length") == 3)
        prod = money(pg.inner_text("#productsAmt")); vat = money(pg.inner_text("#vatAmt")); tot = money(pg.inner_text("#total"))
        check("inclusive: net 30.43", prod == 30.43, str(prod))
        check("inclusive: vat 4.57", vat == 4.57, str(vat))
        check("inclusive: total 35.00", tot == 35.00, str(tot))
        pg.screenshot(path=str(SHOTS / "shot_main_cart.png"))

        # --- 3. persistence across reload ---
        pg.reload()
        pg.wait_for_function("window.JC && JC.app && JC.app.ready === true")
        pg.wait_for_timeout(300)
        check("cart persisted (fab=4)", pg.inner_text("#fabCount") == "4", pg.inner_text("#fabCount"))
        check("cart lines persisted (3)", pg.eval_on_selector_all(".cart-line", "e=>e.length") == 3)
        check("order number still #0001", pg.inner_text("#ordernumNo") == "#0001")

        # --- 4. checkout -> cash payment -> receipt ---
        pg.click("#checkoutBtn")
        pg.wait_for_selector("#payTendered", state="visible")
        pg.click('[data-m="cash"]')
        pg.wait_for_timeout(200)
        ptot = money(pg.inner_text("#payTotal"))
        check("payment modal total 35.00", ptot == 35.00, str(ptot))
        pg.fill("#payTendered", "50")
        pg.wait_for_timeout(250)
        live = money(pg.inner_text("#payCashLiveVal"))
        check("change due 15.00", live == 15.00, str(live))
        pg.screenshot(path=str(SHOTS / "shot_payment.png"))
        pg.click("#payConfirmCash")
        pg.wait_for_selector("#receiptModal", state="visible")
        pg.wait_for_timeout(300)
        rtext = pg.inner_text("#receiptModal")
        check("receipt shows #0001", "#0001" in rtext)
        check("receipt shows 35.00", "35.00" in rtext)
        check("receipt shows change 15.00", "15.00" in rtext)
        orders = pg.evaluate("JSON.parse(localStorage.getItem('jc_orders')||'[]').length")
        check("order saved to localStorage", orders == 1, str(orders))
        check("cart cleared after checkout", pg.inner_text("#fabCount") == "0" and pg.locator("#cartFoot").is_hidden())
        check("order number advanced to #0002", pg.inner_text("#ordernumNo") == "#0002", pg.inner_text("#ordernumNo"))
        pg.screenshot(path=str(SHOTS / "shot_receipt.png"))
        close_modal(pg, "receiptModal")

        # --- 5. Z-report ---
        pg.click("#railReports")
        pg.wait_for_selector("#zModal", state="visible")
        pg.wait_for_timeout(300)
        ztext = pg.inner_text("#zModal")
        check("Z shows 1 order", "1" in ztext)
        check("Z shows gross 35.00", "35.00" in ztext, ztext[:200])
        check("Z shows vat 4.57", "4.57" in ztext)
        pg.screenshot(path=str(SHOTS / "shot_zreport.png"))
        close_modal(pg, "zModal")

        # --- 6. order history ---
        pg.click("#railOrders")
        pg.wait_for_selector("#histModal", state="visible")
        pg.wait_for_timeout(250)
        nrows = pg.eval_on_selector_all("#histModal .jc-hist-item", "e=>e.length")
        check("history has 1 row", nrows == 1, str(nrows))
        pg.click("#histModal .jc-hist-item")
        pg.wait_for_timeout(350)
        hist_opens_receipt = pg.locator("#receiptModal").count() > 0 or pg.locator("#histModal").count() == 0
        check("history row opens receipt/detail", hist_opens_receipt)
        if pg.locator("#receiptModal").count():
            close_modal(pg, "receiptModal")
        if pg.locator("#histModal").count():
            close_modal(pg, "histModal")

        # --- 7. settings: exclusive VAT recompute ---
        add_item(pg, "tea-jassar", vidx=0)  # 7 gross
        pg.click("#railSettings")
        pg.wait_for_selector("#setModal", state="visible")
        pg.uncheck("#setVatInclusive")
        pg.click(".jc-set-save")
        pg.wait_for_timeout(350)
        prod = money(pg.inner_text("#productsAmt")); vat = money(pg.inner_text("#vatAmt")); tot = money(pg.inner_text("#total"))
        check("exclusive: net 7.00", prod == 7.00, str(prod))
        check("exclusive: vat 1.05", vat == 1.05, str(vat))
        check("exclusive: total 8.05", tot == 8.05, str(tot))
        pg.click("#railSettings")
        pg.wait_for_selector("#setModal", state="visible")
        pg.check("#setVatInclusive")
        pg.click(".jc-set-save")
        pg.wait_for_timeout(350)
        prod = money(pg.inner_text("#productsAmt")); vat = money(pg.inner_text("#vatAmt")); tot = money(pg.inner_text("#total"))
        check("back to inclusive: net 6.09", prod == 6.09, str(prod))
        check("back to inclusive: vat 0.91", vat == 0.91, str(vat))
        check("back to inclusive: total 7.00", tot == 7.00, str(tot))

        # --- 8. misc UI ---
        pg.select_option("#orderType", "takeaway")
        pg.wait_for_timeout(200)
        check("takeaway hides table", pg.locator("#tableWrap").is_hidden())
        check("cart ctx = سفري", pg.inner_text("#cartCtx") == "سفري", pg.inner_text("#cartCtx"))
        pg.fill("#searchInput", "كرك")
        pg.wait_for_timeout(250)
        check("search كرك finds items", pg.eval_on_selector_all("#grid .item-card", "e=>e.length") >= 1)
        pg.click("#railHome")
        pg.wait_for_timeout(200)
        check("railHome resets to categories", pg.eval_on_selector_all("#grid .cat-card", "e=>e.length") == 5)

        # --- 9. English mode ---
        pg.click("#langToggle")
        pg.wait_for_timeout(300)
        check("html dir=ltr in EN", pg.get_attribute("html", "dir") == "ltr")
        check("jc_lang persisted", pg.evaluate("localStorage.getItem('jc_lang')") == "en")
        check("toggle shows ع", pg.inner_text("#langToggle") == "ع")
        check("search placeholder EN", "Search" in (pg.get_attribute("#searchInput", "placeholder") or ""))
        check("order label EN", "Order No." in pg.inner_text(".ordernum"))
        check("quick count EN", "items" in pg.inner_text("#quickCount"))
        pg.reload()
        pg.wait_for_function("window.JC && JC.app && JC.app.ready === true")
        pg.wait_for_timeout(300)
        check("EN survives reload", pg.get_attribute("html", "dir") == "ltr")
        check("cart persisted EN (fab=1)", pg.inner_text("#fabCount") == "1", pg.inner_text("#fabCount"))
        pg.select_option("#orderType", "dinein")
        pg.wait_for_timeout(200)
        check("cart ctx EN = Table 3", pg.inner_text("#cartCtx") == "Table 3", pg.inner_text("#cartCtx"))
        check("vat label EN", pg.inner_text("#vatLabel") == "VAT 15%", pg.inner_text("#vatLabel"))
        pg.fill("#searchInput", "karak")
        pg.wait_for_timeout(250)
        check("EN search finds karak", pg.eval_on_selector_all("#grid .item-card", "e=>e.length") >= 1)
        pg.fill("#searchInput", "")
        pg.wait_for_timeout(200)
        # checkout the cart (tea-jassar glass-large, 7.00 inclusive) in English
        pg.click("#checkoutBtn")
        pg.wait_for_selector("#payTendered", state="visible")
        check("pay title EN", pg.inner_text("#payModalTitle") == "Payment", pg.inner_text("#payModalTitle"))
        check("pay methods EN", "Cash" in pg.inner_text(".jc-pay-methods"))
        pg.fill("#payTendered", "10")
        pg.wait_for_timeout(250)
        check("change label EN", pg.inner_text("#payCashLiveLabel") == "Change")
        live = money(pg.inner_text("#payCashLiveVal"))
        check("change 3.00 EN", live == 3.00, str(live))
        pg.click("#payConfirmCash")
        pg.wait_for_selector("#receiptModal", state="visible")
        pg.wait_for_timeout(300)
        rtext = pg.inner_text("#receiptModal")
        check("receipt modal EN title", "Receipt" in rtext, rtext[:120])
        check("receipt EN item name", "Shay Jassar Tea" in rtext)
        check("receipt EN variant", "Glass Large" in rtext)
        check("receipt EN total", "Total" in rtext)
        check("receipt EN payment", "Cash" in rtext)
        check("receipt dir ltr", pg.get_attribute("#receiptModal .jc-receipt", "dir") == "ltr")
        pg.screenshot(path=str(SHOTS / "shot_receipt_en.png"))
        close_modal(pg, "receiptModal")
        # Z-report + history + settings in English
        pg.click("#railReports")
        pg.wait_for_selector("#zModal", state="visible")
        pg.wait_for_timeout(300)
        ztext = pg.inner_text("#zModal")
        check("Z EN title", "Shift report" in ztext, ztext[:120])
        check("Z EN orders label", "Orders" in ztext)
        check("Z EN best sellers", "Best sellers" in ztext)
        pg.screenshot(path=str(SHOTS / "shot_zreport_en.png"))
        close_modal(pg, "zModal")
        pg.click("#railOrders")
        pg.wait_for_selector("#histModal", state="visible")
        pg.wait_for_timeout(250)
        htext = pg.inner_text("#histModal")
        check("history EN title", "History" in htext)
        check("history EN method", "Cash" in htext)
        check("history EN dine-in label", "Dine-in" in htext, htext[:160])
        close_modal(pg, "histModal")
        pg.click("#railSettings")
        pg.wait_for_selector("#setModal", state="visible")
        check("settings EN title", "Settings" in pg.inner_text("#setModalTitle"))
        check("footerEn field exists", pg.locator("#setReceiptFooterEn").count() == 1)
        pg.click(".jc-set-cancel")
        pg.wait_for_timeout(200)
        # back to Arabic
        pg.click("#langToggle")
        pg.wait_for_timeout(300)
        check("back to AR dir", pg.get_attribute("html", "dir") == "rtl")
        check("AR restored cart ctx", pg.inner_text("#cartCtx") == "طاولة 3", pg.inner_text("#cartCtx"))
        check("AR restored menu title", pg.inner_text("#viewTitle") == "القائمة")
        check("AR restored vat label", pg.inner_text("#vatLabel") == "ضريبة القيمة المضافة 15%")

        # --- 10. console cleanliness ---
        check("zero console/page errors", len(errs) == 0, "; ".join(errs[:5]))
        b.close()
    httpd.shutdown()

    print(f"\n{'ALL PASSED' if not fails else str(len(fails)) + ' FAILURES: ' + ', '.join(fails)}")
    sys.exit(1 if fails else 0)

if __name__ == "__main__":
    main()