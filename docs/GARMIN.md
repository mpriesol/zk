# Garmin Connect v Cestou Zimy

Aplikácia funguje aj bez Garminu. Keď sú tri premenné prázdne, tlačidlo sa nezobrazuje a trasy Garmin API sú vypnuté. Na aktiváciu pre viac účastníkov použi **Garmin Connect Developer Program → Business → Starter → Activity API**. Každý účastník si sám dobrovoľne prepojí svoj účet cez OAuth 2.0 s PKCE.

## Registrácia a aktivácia

1. Najprv dokonči presun na [priprava.zimnykurz.sk](https://priprava.zimnykurz.sk/) a skontroluj HTTPS. V [Garmin Connect Developer Program](https://developer.garmin.com/gc-developer-program/overview/) požiadaj o Starter pre organizátora kurzu. Osobný kľúč pre jedného športovca sem nepatrí. Verejná stránka uvádza obmedzenú kapacitu, doručovanie cez Push a absenciu histórie. Presnú kapacitu a povolené použitie potvrď vo svojom účte.
2. Pri vytvorení aplikácie vyžiadaj iba export aktivít. Popíš dobrovoľný import, voľbu medzi automatickým zdieľaním v uzavretej skupine a ručným potvrdením aj použitie v odmenách a štatistikách. Pred spustením s účastníkmi over tieto použitia, pravidlá zobrazovania pôvodu dát a zverejni informácie o spracúvaní údajov vrátane tepu, záloh, výmazu a kontaktu na organizátora.
3. Ako návratovú adresu OAuth zadaj presne `https://priprava.zimnykurz.sk/api/garmin/callback`. Pri inej adrese aplikácie sa URL skladá z aktuálneho `APP_URL` a `/api/garmin/callback`. Adresy s presmerovaním nepoužívaj.
4. Na serveri vygeneruj jednorazovo vlastné náhodné tajomstvo pre doručovanie cez `openssl rand -hex 32`. Vlož ho spolu s klientskymi údajmi z portálu do existujúceho súboru `/opt/cestou-zimy/zk.env`. Každý riadok má byť v súbore len raz, bez úvodzoviek. Ukážkové zástupné hodnoty nahraď.

```dotenv
GARMIN_CLIENT_ID=<identifikátor aplikácie>
GARMIN_CLIENT_SECRET=<tajomstvo aplikácie>
GARMIN_PUSH_SECRET=<64 náhodných hexadecimálnych znakov>
```

5. Na serveri s nasadenou touto verziou načítaj nové nastavenia. Over, že používaš obraz zostavený s aktuálnym APP_URL.

```sh
cd /opt/cestou-zimy
chmod 600 zk.env
unset APP_URL
docker compose --env-file zk.env -p cestou-zimy up -d --no-deps --force-recreate --no-build --wait zk-app
```

6. V [Garmin API Tools](https://apis.garmin.com/tools/endpoints) nastav doručovanie **Push** pre **Activities** (súhrny), **Deregistrations** a **User Permissions Change**. Zapni všetky tri. Môžu používať tú istú URL adresu `https://priprava.zimnykurz.sk/api/garmin/push/<GARMIN_PUSH_SECRET>`. Zástupný text aj so zátvorkami nahraď iba tretím tajomstvom. Bez koncovej lomky. Nepoužívaj klientsky secret v URL. Nezapínaj Ping/Pull, vzorky, mapy alebo FIT súbory.
7. V appke otvor **Ja → Garmin Connect**, potvrď súhlas, stlač **Prepojiť s Garminom** a povoľ aktivity. Po prvom prenose spusti v portáli partnerské overenie podľa pridelených oprávnení. Bez reálnych klientskych údajov sa tento krok lokálne nedá overiť.

## Zdieľanie aktivít

V **Ja → Garmin Connect** je pri novom prepojení predvolené automatické zdieľanie so skupinou. Používateľ musí s importom v zvolenom režime súhlasiť. Pôvodné prepojenia aj staršie verzie klienta bez tejto voľby ostávajú v ručnom režime. Zmenu režimu po prepojení ukladá server pre konkrétneho člena. Prejaví sa pri prvom doručení ďalšej aktivity, čakajúce návrhy zostanú súkromné.

Pri automatickom zdieľaní sa zápis hneď objaví v denníku a započíta sa do výziev a odmien. Súkromný návrh vznikne pri neznámom alebo nedostupnom športe a pri možnej zhode s ručným zápisom toho istého člena v rovnakom dni a športe (rozdiel trvania pod minútu alebo vzdialenosti pod 50 m). Opakované doručenie s rovnakým identifikátorom nevytvorí druhý zápis.

## Keď po súhlase zostane tlačidlo Prepojiť

O úspechu rozhoduje stav **Pripojené** alebo **Na kontrolu** v časti **Ja → Garmin Connect**. HTTP 200 pri teste s prázdnym zoznamom aktivít overí iba príjem správ Push. Dokončenie prepojenia vyžaduje samostatné potvrdenie oprávnenia `ACTIVITY_EXPORT` z Garminu.

- Ak Garmin nepotvrdí zdieľanie aktivít, over **Activity API** v nastavení aplikácie a **Aktivity** pri pripájaní účtu.
- Ak je zoznam povolení prázdny, ZK ho po 750 ms načíta ešte raz. Ak zostane prázdny, počkaj chvíľu a začni nový pokus v ZK.
- Ak ZK nerozpozná odpoveď, prepojenie sa neuloží. Organizátorovi pošli iba text hlášky a čas pokusu. Neposielaj návratovú adresu s parametrami ani žiadne tokeny.

Po oprave začni nové prepojenie v ZK. Starý autorizačný kód sa nedá použiť druhýkrát.

## Kontrola pred pozvaním skupiny

- Vypni automatické zdieľanie, zaznamenaj tréning počas prípravy a synchronizuj hodinky. V **Ja → Garmin Connect** uvidíš súkromný návrh. Iný člen ho neuvidí a do odmien sa zatiaľ nezapočíta. Naraz sa načítava najviac 50 najnovších čakajúcich návrhov.
- Zapni automatické zdieľanie a synchronizuj ďalší tréning. V **Spolu** over nový zápis, v **Ja** pôvodný súkromný návrh. Vypnutie zdieľania ponechá už zverejnené zápisy v denníku.
- Vyskúšaj **Skontrolovať**, oprav druh aktivity a prípadne odstráň tep. Až **Uložiť** sprístupní zápis skupine. Ak už máš podobný manuálny zápis, uvidíš upozornenie. Zvoľ **Vynechať**, ak by to bol duplikát. Aplikácia nespája existujúce zápisy automaticky.
- Pri importe sa prednostne použije čas časovača, inak trvanie zo súhrnu. Dátum určuje časové pásmo kurzu. Podporované sú tréningy do 24 hodín, mimo obdobia prípravy ani do budúcnosti sa návrh nevytvorí. Pri kombinovanom tréningu sa ignorujú podriadené časti s parentSummaryId. Neznámy šport vyžaduje výber. Chýbajúce hodnoty zostávajú prázdne.
- Opakované doručenie toho istého tréningu skontroluj v portáli. Zostane najviac jeden návrh a po potvrdení jeden zápis. Zdieľaný záznam má uvedený zdroj Garmin, pri rozpoznanom modeli aj názov zariadenia. Priemerný tep v rozhraní dostane iba autor, do súhrnov a exportov sa neposiela. GPS, sériové čísla a jednotlivé vzorky sa neukladajú.
- Over odpojenie v appke aj v Garmin Connect. Pri odpojení z appky sa lokálne odstránia tokeny a všetky návrhy. Appka skúsi zrušiť aj registráciu u Garminu. Ak sa to nepodarí, odstráň prístup v Garmin Connect v časti Pripojené aplikácie. Potvrdené zápisy zostávajú, kým ich autor alebo organizátor neodstráni. Zrušenie členstva a nový ročník odstránia lokálne prepojenia aj návrhy. Oprávnenie v Garmin Connect sa vtedy ruší priamo u Garminu.
- Neprenášaj klientsky secret, tokeny ani celú Push URL do Gitu, ticketov, chatu alebo verejných logov. Skontroluj aj prípadnú ďalšiu proxy. Push URL obsahuje tajomstvo. Pri jeho úniku ho vymeň na oboch stranách. Caddy pre novú doménu vynecháva prístupové záznamy cesty /api/garmin/. Chráň aj SQLite a zálohy. Tokeny sú šifrované pomocou Better Auth. Potvrdené údaje a návrhy sú v SQLite čitateľné správcom servera.
- Na vypnutie integrácie najprv odpoj používateľov a zruš doručovanie na portáli. Odstránenie troch premenných a opätovné načítanie kontajnera iba vypne API. Samo osebe neodstráni uložené prepojenia.

## Zdroje a overenie

- [Activity API](https://developer.garmin.com/gc-developer-program/enterprise/activity-api/)
- [Garmin OAuth 2.0 PKCE](https://developerportal.garmin.com/sites/default/files/OAuth2PKCE_1.pdf)
- [Pravidlá uvádzania zdroja Garmin](https://developer.garmin.com/brand-guidelines/api-brand-guidelines/)
- [Nezávislý opis Starter prístupu a registrácie](https://mtl.dev/blog/garmin-connect-developer-program-in-one-afternoon)

Lokálne testy používajú skutočné prihlasovanie ZK a izolovanú SQLite. Volania na Garmin nahrádza simulovaný poskytovateľ. Vlastné nastavenia v portáli, skutočné tvary doručených správ, súhlas a doručenie zo zariadenia treba overiť pred sprístupnením skupine.
