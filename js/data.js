/* js/data.js — menu data + defaults (extracted verbatim from the verified preview build) */
(function (root) {
"use strict";
root.JC = root.JC || {};

const IMG = "assets/img/";
const GLASS="قزاز", PAPER="ورق", LARGE="كبير", SMALL="صغير", MEDIUM="وسط";
const riy = n => '<span class="num" dir="ltr">⃁ ' + n + "</span>";

const CATEGORIES = [
  {id:"teas",        name:"أنواع الشاي",      img:"tea-jassar-glass.webp"},
  {id:"specialists", name:"مشروبات مختصة",    img:"sp-saudi.webp"},
  {id:"pots",        name:"البراد والمقبلات", img:"pot-barad.webp"},
  {id:"puff",        name:"بف",               img:"puff-cheddar.webp"},
  {id:"addons",      name:"الإضافات",         img:"mint-saffron.webp"},
];

function teaVars(gL,gS,pL,pS){return [
  {label:GLASS+" "+LARGE, price:gL},
  {label:GLASS+" "+SMALL, price:gS},
  {label:PAPER+" "+LARGE, price:pL},
  {label:PAPER+" "+SMALL, price:pS},
];}

const ITEMS = [
  // teas
  {id:"tea-jassar",  cat:"teas", name:"شاي جسار",       imgs:["tea-jassar-glass.webp","tea-jassar-paper.webp"],  variants:teaVars(7,6,5,4)},
  {id:"tea-smoked",  cat:"teas", name:"شاي مدخن",       imgs:["tea-smoked-glass.webp","tea-smoked-paper.webp"],  variants:teaVars(7,6,5,4)},
  {id:"tea-green",   cat:"teas", name:"شاي أخضر",       imgs:["tea-green-glass.webp","tea-green-paper.webp"],   variants:teaVars(7,6,5,4)},
  {id:"tea-karak",   cat:"teas", name:"كرك",            imgs:["tea-karak-glass.webp","tea-karak-paper.webp"],   variants:teaVars(8,7,6,5)},
  {id:"tea-maghribi",cat:"teas", name:"شاي مغربي",      imgs:["tea-jassar-glass.webp","tea-jassar-paper.webp"], variants:teaVars(7,6,5,4)},
  {id:"tea-iraqi",   cat:"teas", name:"شاي عراقي",      imgs:["tea-jassar-glass.webp","tea-jassar-paper.webp"], variants:teaVars(7,6,5,4)},
  {id:"mint-saffron",cat:"teas", name:"نعناع وزعفران", imgs:["mint-saffron.webp","mint-saffron-paper.webp"],    variants:teaVars(7,6,5,4)},
  // specialists
  {id:"sp-saudi",    cat:"specialists", name:"قهوة سعودية", sub:"دلة مع التمر", imgs:["sp-saudi.webp"],    price:12},
  {id:"sp-turkish",  cat:"specialists", name:"قهوة تركية",  imgs:["sp-turkish.webp"],  price:7},
  {id:"v60",         cat:"specialists", name:"V60",         sub:"كبير / صغير", imgs:["v60-cup.webp"], price:9},
  {id:"sp-karkadeh", cat:"specialists", name:"كركدية",      imgs:["sp-karkadeh.webp"], price:10},
  {id:"sp-icedtea",  cat:"specialists", name:"ايس تي",      imgs:["sp-icedtea.webp"],  price:10},
  // pots & snacks
  {id:"pot-barad",   cat:"pots", name:"براد", imgs:["pot-barad.webp"],
    variants:[{label:LARGE,price:20},{label:MEDIUM,price:17},{label:SMALL,price:14}]},
  {id:"pot-abuarbaa",cat:"pots", name:"براد ابو اربعة", imgs:["pot-abuarbaa.webp"], price:7},
  {id:"snack-tray",  cat:"pots", name:"مكسرات مشكلة", imgs:["snack-tray.webp"],
    variants:[{label:LARGE,price:7},{label:SMALL,price:5}]},
  {id:"snack-cake",  cat:"pots", name:"كيك برتقال", imgs:["snack-cake.webp"], price:5},
  // puff
  {id:"puff-salty",   cat:"puff", name:"جبن مالح",     imgs:["puff-salty.webp"],   price:2},
  {id:"puff-cheddar", cat:"puff", name:"جبن شيدر",     imgs:["puff-cheddar.webp"], price:2},
  {id:"puff-habanero",cat:"puff", name:"شيدر هالبينو", imgs:["puff-habanero.webp"],price:2},
  // addons (no price on the printed menu)
  {id:"ad-mint",   cat:"addons", name:"نعناع",        free:true},
  {id:"ad-habaq",  cat:"addons", name:"حبق",          free:true},
  {id:"ad-zatar",  cat:"addons", name:"زعتر",         free:true},
  {id:"ad-saih",   cat:"addons", name:"شيح",          free:true},
  {id:"ad-khzama", cat:"addons", name:"خزامة",        free:true},
  {id:"ad-stevia", cat:"addons", name:"سكر استيفيا", free:true},
];

const QUICK_IDS = ["tea-jassar","tea-karak","tea-smoked","sp-saudi","v60","sp-icedtea","sp-karkadeh","pot-barad","puff-cheddar","sp-turkish"];

root.JC.DATA = {
  IMG: IMG,
  CATEGORIES: CATEGORIES,
  ITEMS: ITEMS,
  QUICK_IDS: QUICK_IDS,
  CAFE: { nameAr: "شاي جسار", nameEn: "SHAY JASSAR", address: "", phone: "", crNumber: "", vatNumber: "" },
  DEFAULT_SETTINGS: { vatRate: 0.15, vatInclusive: true, autoPrint: false, receiptFooter: "شكرًا لزيارتكم 🌸" },
};
})(typeof window !== "undefined" ? window : globalThis);
