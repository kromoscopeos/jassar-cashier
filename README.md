# Jassar Cashier — شاي جسار

A tablet point-of-sale ordering interface for **Shay Jassar (شاي جسار)** café — a self-contained, interactive **RTL Arabic** preview.

![Jassar Cashier — home](screenshot.png)

## Features

- **Quick-access strip** — best sellers one tap away
- **Category grid** — أنواع الشاي · مشروبات مختصة · البراد والمقبلات · بف · الإضافات
- **Item cards** — real product photos + prices with the ⃁ Saudi riyal sign
- **Variant picker** — bottom sheet with serving/size options (قزاز / ورق · كبير / وسط / صغير)
- **Cart rail** — live totals, quantity steppers, table selector + dine-in toggle
- **Search** — filter the menu by name
- **On-brand** — Jassar palette, Aref Ruqaa / Cairo type, Riyal Sign glyph

## Run it

No build step, no dependencies. Open `index.html` directly in a browser, or serve it:

```bash
python -m http.server 8080
# → http://localhost:8080
```

## Data & artwork

Menu names, prices, and imagery come from the [jassar-menu](https://github.com/kromoscopeos/jassar-menu) project. Prices are the genuine menu prices (قزاز / ورق × كبير / وسط / صغير where applicable) — nothing is invented.

## Tech

- One self-contained `index.html` — HTML + CSS + vanilla JS, no framework, no build
- Local WOFF2 font subsets (`fonts.css`) — renders fully offline
- RTL-first, tablet-oriented layout

---

> Demo / preview build — not a production payment system.