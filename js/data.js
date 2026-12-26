/* js/data.js — menu data + defaults (extracted verbatim from the verified preview build).
 * Bilingual: every user-facing name carries `nameEn` (and variants `labelEn`);
 * Arabic stays canonical — i18n helpers fall back to it when en is missing.
 * Prices are language-independent and must stay in sync with the menu site. */
(function (root) {
"use strict";
root.JC = root.JC || {};

const IMG = "assets/img/";
const GLASS="قزاز", PAPER="ورق", LARGE="كبير", SMALL="صغير", MEDIUM="وسط";
const GLASS_EN="Glass", PAPER_EN="Paper", LARGE_EN="Large", SMALL_EN="Small", MEDIUM_EN="Medium";
const riy = n => '<span class="num" dir="ltr">⃁ ' + n + "</span>";

const CATEGORIES = [
  {id:"teas",        name:"أنواع الشاي",      nameEn:"Teas",           img:"tea-jassar-glass.webp"},
  {id:"specialists", name:"مشروبات مختصة",    nameEn:"Specialty Drinks", img:"sp-saudi.webp"},
  {id:"pots",        name:"البراد والمقبلات", nameEn:"Pots & Snacks", img:"pot-barad.webp"},
  {id:"puff",        name:"بف",               nameEn:"Puffs",          img:"puff-cheddar.webp"},
  {id:"addons",      name:"الإضافات",         nameEn:"Add-ons",        img:"mint-saffron.webp"},
];

function teaVars(gL,gS,pL,pS){return [
  {label:GLASS+" "+LARGE, labelEn:GLASS_EN+" "+LARGE_EN, price:gL},
  {label:GLASS+" "+SMALL, labelEn:GLASS_EN+" "+SMALL_EN, price:gS},
  {label:PAPER+" "+LARGE, labelEn:PAPER_EN+" "+LARGE_EN, price:pL},
  {label:PAPER+" "+SMALL, labelEn:PAPER_EN+" "+SMALL_EN, price:pS},
];}

const ITEMS = [
  // teas
  {id:"tea-jassar",  cat:"teas", name:"شاي جسار",       nameEn:"Shay Jassar Tea",  imgs:["tea-jassar-glass.webp","tea-jassar-paper.webp"],  variants:teaVars(7,6,5,4)},
  {id:"tea-smoked",  cat:"teas", name:"شاي مدخن",       nameEn:"Smoked Tea",        imgs:["tea-smoked-glass.webp","tea-smoked-paper.webp"],  variants:teaVars(7,6,5,4)},
  {id:"tea-green",   cat:"teas", name:"شاي أخضر",       nameEn:"Green Tea",         imgs:["tea-green-glass.webp","tea-green-paper.webp"],   variants:teaVars(7,6,5,4)},
  {id:"tea-karak",   cat:"teas", name:"كرك",            nameEn:"Karak Tea",         imgs:["tea-karak-glass.webp","tea-karak-paper.webp"],   variants:teaVars(8,7,6,5)},
  {id:"tea-maghribi",cat:"teas", name:"شاي مغربي",      nameEn:"Moroccan Tea",      imgs:["tea-jassar-glass.webp","tea-jassar-paper.webp"], variants:teaVars(7,6,5,4)},
  {id:"tea-iraqi",   cat:"teas", name:"شاي عراقي",      nameEn:"Iraqi Tea",         imgs:["tea-jassar-glass.webp","tea-jassar-paper.webp"], variants:teaVars(7,6,5,4)},
  {id:"mint-saffron",cat:"teas", name:"نعناع وزعفران", nameEn:"Mint & Saffron Tea", imgs:["mint-saffron.webp","mint-saffron-paper.webp"],    variants:teaVars(7,6,5,4)},
  // specialists
  {id:"sp-saudi",    cat:"specialists", name:"قهوة سعودية", nameEn:"Saudi Coffee", sub:"دلة مع التمر", subEn:"Dallah & dates", imgs:["sp-saudi.webp"],    price:12},
  {id:"sp-turkish",  cat:"specialists", name:"قهوة تركية",  nameEn:"Turkish Coffee",  imgs:["sp-turkish.webp"],  price:7},
  {id:"v60",         cat:"specialists", name:"V60",         nameEn:"V60", sub:"كبير / صغير", subEn:"Large / Small", imgs:["v60-cup.webp"], price:9},
  {id:"sp-karkadeh", cat:"specialists", name:"كركدية",      nameEn:"Hibiscus (Karkadeh)", imgs:["sp-karkadeh.webp"], price:10},
  {id:"sp-icedtea",  cat:"specialists", name:"ايس تي",      nameEn:"Iced Tea",      imgs:["sp-icedtea.webp"],  price:10},
  // pots & snacks
  {id:"pot-barad",   cat:"pots", name:"براد", nameEn:"Tea Pot", imgs:["pot-barad.webp"],
    variants:[{label:LARGE,labelEn:LARGE_EN,price:20},{label:MEDIUM,labelEn:MEDIUM_EN,price:17},{label:SMALL,labelEn:SMALL_EN,price:14}]},
  {id:"pot-abuarbaa",cat:"pots", name:"براد ابو اربعة", nameEn:"Abu Arbaa Pot", imgs:["pot-abuarbaa.webp"], price:7},
  {id:"snack-tray",  cat:"pots", name:"مكسرات مشكلة", nameEn:"Mixed Nuts", imgs:["snack-tray.webp"],
    variants:[{label:LARGE,labelEn:LARGE_EN,price:7},{label:SMALL,labelEn:SMALL_EN,price:5}]},
  {id:"snack-cake",  cat:"pots", name:"كيك برتقال", nameEn:"Orange Cake", imgs:["snack-cake.webp"], price:5},
  // puff
  {id:"puff-salty",   cat:"puff", name:"جبن مالح",     nameEn:"Salty Cheese",    imgs:["puff-salty.webp"],   price:2},
  {id:"puff-cheddar", cat:"puff", name:"جبن شيدر",     nameEn:"Cheddar Cheese",  imgs:["puff-cheddar.webp"], price:2},
  {id:"puff-habanero",cat:"puff", name:"شيدر هالبينو", nameEn:"Cheddar Habanero", imgs:["puff-habanero.webp"],price:2},
  // addons (no price on the printed menu)
  {id:"ad-mint",   cat:"addons", name:"نعناع",        nameEn:"Mint",             free:true},
  {id:"ad-habaq",  cat:"addons", name:"حبق",          nameEn:"Basil",            free:true},
  {id:"ad-zatar",  cat:"addons", name:"زعتر",         nameEn:"Za'atar",          free:true},
  {id:"ad-saih",   cat:"addons", name:"شيح",          nameEn:"Saih",             free:true},
  {id:"ad-khzama", cat:"addons", name:"خزامة",        nameEn:"Khuzama",          free:true},
  {id:"ad-stevia", cat:"addons", name:"سكر استيفيا", nameEn:"Stevia Sweetener", free:true},
];

const QUICK_IDS = ["tea-jassar","tea-karak","tea-smoked","sp-saudi","v60","sp-icedtea","sp-karkadeh","pot-barad","puff-cheddar","sp-turkish"];

root.JC.DATA = {
  IMG: IMG,
  CATEGORIES: CATEGORIES,
  ITEMS: ITEMS,
  QUICK_IDS: QUICK_IDS,
  CAFE: { nameAr: "شاي جسار", nameEn: "SHAY JASSAR", address: "", phone: "", crNumber: "", vatNumber: "" },
  DEFAULT_SETTINGS: { vatRate: 0.15, vatInclusive: true, autoPrint: false, receiptFooter: "شكرًا لزيارتكم 🌸", receiptFooterEn: "Thank you for your visit 🌸" },
};
})(typeof window !== "undefined" ? window : globalThis);