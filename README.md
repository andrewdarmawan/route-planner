# Route planner tools

Personal cycling route tools for Firefox and Chrome. The first tool is a GPX viewer: when a `.gpx` file finishes downloading, it opens on a map with distance, climbing and an elevation profile. No upload and no extra clicks.

It can also colour main roads by how much traffic they carry, show the rain radar with the next hour's forecast, show the wind forecast for the next three days and the headwind and tailwind along a route, mark convenience stores and michi-no-eki, show where cherry blossom should be at its best and how the autumn leaves are reported today, and open Google Street View or Google Maps at any spot on the map. On Strava's route builder and other map pages it puts the same traffic, rain, wind, shops, blossom and autumn colours layers on Strava's own map, and adds a **Google Maps here** button.

## Try it

1. Download or clone this repository.
2. In Firefox, open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and choose `extension/manifest.json`.
4. Download any `.gpx` file. A viewer tab opens when the download finishes.

A temporary add-on is removed when Firefox restarts. See [Keeping it installed](#keeping-it-installed) for a permanent install.

### In Chrome

Chrome needs its own manifest, which a build step writes:

1. Run `npm install`, then `npm run build:chrome`. This writes the folder `dist/chrome`.
2. In Chrome, open `chrome://extensions` and switch on **Developer mode** (top right).
3. Click **Load unpacked** and choose `dist/chrome`.
4. Download any `.gpx` file.

It stays installed when Chrome restarts. After pulling a newer version, run the build again and click the reload arrow on the extension's card. Edge, Brave and other Chromium browsers load the same folder the same way. See [Chrome](#chrome) for what differs.

## What the viewer does

- Shows the route on a map with start, finish, direction arrows, distance markers and waypoints.
- Shows distance, climbing, descent and the high point.
- Draws an elevation profile. Move over the profile or the route to read distance, height and gradient at that spot.
- Offers four base maps: three from the Geospatial Information Authority of Japan (pale, standard, aerial photo) and OpenStreetMap. Zoomed out past about 300 km across, the Japanese maps hand over to OpenStreetMap (see [Map credits](#map-credits)).
- Reads files in the encoding they declare, so Japanese names in Shift_JIS or EUC-JP files come out right.
- Colours main roads by vehicles per day when **Traffic** is switched on (see [Traffic layer](#traffic-layer)).
- Shows the rain radar for Japan when **Rain** is switched on, for the past hour and the next (see [Rain layer](#rain-layer)).
- Shows the wind forecast for the next three days when **Wind** is switched on, and colours the route by headwind and tailwind for a start time and speed you choose (see [Wind layer](#wind-layer)).
- Marks convenience stores and michi-no-eki when **Shops** is switched on (see [Shops layer](#shops-layer)).
- Marks cherry blossom spots when **Blossom** is switched on, as they should look on a day you choose (see [Blossom layer](#blossom-layer)), and, when **Autumn** is, a maple leaf for each place that reports its autumn colours on tenki.jp, coloured by what it reported today (see [Autumn colours](#autumn-colours)).
- Offers **Street View here** and **Google Maps here** when you click the map (see [Street View](#street-view) and [Google Maps here](#google-maps-here)).
- Opens files you drop into the window or pick with **Open file**.
- Keeps the last 10 routes so they can be reopened from the toolbar button.
- Has a switch for automatic opening, on the page the toolbar button opens.

## How a download reaches the viewer

Browsers do not let an extension read a downloaded file from disk. So the extension gets the contents another way, depending on how the site offered the file.

| How the site offers the file | How the extension reads it |
| --- | --- |
| A normal link (`https://…/route.gpx`) | It fetches the same address again, with your cookies. |
| Built in the page (`blob:` address), as AI chat apps usually do | A small script on the page notices GPX content at the moment the page prepares the download. |
| A `data:` address | In Firefox, it decodes the address. Chrome tells extensions only the first 8,192 characters of such an address, so there all but the smallest files open the "drop it in" page instead. |
| Anything it cannot read back, such as a link that works once | The viewer opens and asks you to drop the file in. **Show the download in its folder** takes you to it. |

Files built in a page are held in case a download follows, in session storage that the browser clears when it closes. That storage holds about 10 MB in total, so only the three newest are kept and a file over 8 MB is not held at all; such a file opens the "drop it in" page instead. Nothing is held while automatic opening is switched off, and switching it off forgets what was held.

**Show in folder** appears only when the browser's download list still has the file under the same name. Firefox renumbers downloads each time it starts, so after a restart the button may be missing for older routes there.

## Traffic layer

Switch **Traffic** on in the toolbar to colour roads by how many vehicles use them in a day. Click a coloured road for its name, vehicles a day, how many of those are trucks and buses, and its lanes.

| Colour | Vehicles a day |
| --- | --- |
| Lightest, thinnest | Under 1,000 (quiet) |
| | 1,000 to 5,000 |
| | 5,000 to 10,000 |
| Darkest, widest | Over 10,000 (heavy) |
| Grey | In the census, but without a count |
| Grey, dashed | Expressway, where bicycles are not allowed |

The roads are pink at first. The **Colour** buttons under the legend switch them to purple (the colour before version 0.14), green, brown or black, and the choice is kept.

Things to know when reading it:

- **Roads without colour were not counted.** The data covers expressways, national roads, prefectural roads and the main roads of the big designated cities. Ordinary city, town and village roads are not in it, and those are mostly the quiet ones.
- **The four bands are a starting guess**, not a standard. They are one list in `extension/viewer/traffic.js` and easy to tune against roads you know.
- **The counts are from autumn 2021**, mostly on weekdays, and some sections are estimates rather than counts. Traffic that autumn may have been a little below normal, and a road to a famous autumn-colour spot is busier on a November weekend than its number suggests.
- Some national road bypasses are closed to bicycles too, and the data does not say which.

The data is Japan's Road Traffic Census of 2021 (令和3年度 全国道路・街路交通情勢調査) from the Ministry of Land, Infrastructure, Transport and Tourism, under the Public Data License 1.0. The map tiles made from it are built and hosted by [shiwaku/mlit-road-traffic-census-converter](https://github.com/shiwaku/mlit-road-traffic-census-converter). The viewer reads that project's 655 MB tile file a few kilobytes at a time, only for the area on screen. If that host ever goes away, the same project publishes the file for download, and the viewer can be pointed at a copy (see [Development](#development)).

## Rain layer

Switch **Rain** on in the toolbar to draw the rain radar over the map. It starts on the newest picture. The slider steps through the past hour as measured and the next hour as forecast, five minutes at a time, and **Latest** goes back to now. While the layer is on, it looks for a newer picture every two and a half minutes.

The pictures are the Japan Meteorological Agency's high-resolution precipitation nowcast (高解像度降水ナウキャスト), the same ones its [雨雲の動き](https://www.jma.go.jp/bosai/nowc/) page shows, in the agency's own colours. They cover Japan and the sea around it, and are drawn under the route and the traffic roads.

What to keep in mind:

- **The addresses are not a documented service.** They are what JMA's own page requests, and they were checked against the live site on 2026-12-01. JMA allows its content to be reused with the source named, but it can change these addresses without notice. If Rain shows "not available", that is the first thing to suspect. They are all in `extension/viewer/rain.js`.
- **The forecast can be five minutes short.** JMA publishes a new measurement a minute or so before the forecast that goes with it, so the slider sometimes reaches 55 minutes ahead until the next refresh.
- **JMA has pictures at every second zoom level only.** At the levels in between, the viewer cuts them out of the next level out, so the rain looks a little coarser there.
- **Zoomed in past about 150 km across, the pictures do not get sharper.** Each rain cell is then drawn as a visible square, which is honest about how fine the data is.

## Wind layer

Switch **Wind** on in the toolbar to see the wind move over the map, in the way of windy.com: white streaks flow where the wind blows, faster where it is stronger, over a wash of colour for how strong it is: calm (under 2 m/s), light, moderate, fresh, strong, and very strong (11 m/s and over). While the map moves the wind is hidden, and it is drawn again once the map stops. With reduced motion asked for in the system settings, the streaks are drawn once and stay still. The slider steps through the forecast an hour at a time for the next three days, and **Now** goes back to the hour now. Click the map for the wind at that spot in words, for example "5.0 m/s (18 km/h) from the NW, gusts 11 m/s".

With a route open, the legend also shows **Along your route**. Pick when you set off and your average speed (22 km/h at first, and kept for next time; count stops in it), and the route is coloured stretch by stretch by the wind you meet there at the time you get there:

- dark red, a strong headwind (3 m/s or more in your face), and orange, a headwind (1 to 3 m/s);
- grey, little either way, which includes wind from the side;
- light blue, a tailwind (1 to 3 m/s), and dark blue, a strong one.

Under it are your finish time, how much of the way is into the wind and how much with it, the strongest headwind and where, the strongest gusts, and how much has a strong wind from the side. Moving over the profile or the route adds the wind there to the readout. Changing the start time also moves the wind on the map to that hour, so the map shows what you set off into. Stretches you would reach after the forecast ends are drawn pale grey and left out of the numbers.

Notes on the data:

- **The forecast is [Open-Meteo](https://open-meteo.com/)'s.** It is free for personal, non-commercial use and needs no key. Over Japan its default forecast gives the wind of the Japan Meteorological Agency's MSM model, which has a point every 5 km, is run every three hours and reaches about four days ahead. MSM has no gusts, so Open-Meteo fills those in from other models. This was checked live on 2026-12-14: Open-Meteo's wind over Tokyo matched its `jma_msm` model hour for hour, and that model alone gave no gusts. Further ahead than MSM reaches, Open-Meteo uses other models.
- **The wind is 10 m above open ground.** In a valley, a town or a forest it is usually weaker at your height, and on a ridge or by the sea it can be stronger.
- **Open-Meteo allows about 10,000 places a day** to be asked about, counting each place in a request. The wind on the map comes from a grid of at most 300 places for any view (every 5 km when zoomed in, further apart when zoomed out, and only over Japan), and each place's forecast is kept for an hour, so moving the map back over an area, in the same tab, asks for nothing new (a new viewer tab starts afresh). A route asks about each 5 km square it passes through. Open-Meteo also allows only 600 places a minute: zooming out quickly over a wide area can reach that, and then the legend says so and asks again a minute later by itself. If the day's allowance is used up, the legend says so; it comes back at 9:00 Japan time (midnight UTC).
- The layer looks for a fresher forecast every ten minutes while it is on, and only for places older than an hour.

## Shops layer

Switch **Shops** on in the toolbar to mark convenience stores and michi-no-eki (roadside stations) on the map. Each is a round badge: a letter on the chain's colour for the big chains (7 for 7-Eleven, F for FamilyMart, L for Lawson and so on), C for other convenience stores, and 道 for a michi-no-eki. Click a badge for the place's name, its opening hours where OpenStreetMap has them, and a link to it on OpenStreetMap.

Zoomed out, badges that would overlap give way to each other, michi-no-eki first, so a city shows a sample rather than a solid mass. From street level every one is drawn.

The data is from [OpenStreetMap](https://www.openstreetmap.org/copyright). It comes as one file for all of Japan, about a megabyte to download, which the viewer fetches the first time the layer is switched on. A job in this repository rebuilds that file on the 3rd of each month from a daily extract of Japan ([OpenStreetMap France's](https://download.openstreetmap.fr/extracts/asia/), or [Geofabrik's](https://download.geofabrik.de/asia/japan.html) when that is slow or down) and publishes it on the repository's `data` branch (see [Development](#development)). The viewer does not ask OpenStreetMap's own servers anything, and nothing about the area you are looking at is sent anywhere.

What to keep in mind:

- **It is up to a month old, and only as good as OpenStreetMap.** A store that closed last week may still be shown, a new one may be missing, and opening hours are mapped for some places only. The legend shows the date of the data.
- **A michi-no-eki is found by its name.** OpenStreetMap has no tag of its own for them, so the layer takes rest areas and service areas whose name says 道の駅, and tourist information points and car parks named that way where a station is mapped as nothing else. A shop or restaurant inside a station is not taken for the station, so one mapped only as a shop is still missed. On 1 December 2026 the rest areas alone gave about 1,000 of the roughly 1,230 that exist. A station mapped more than once (its building, its grounds, its car parks) is shown once, as the rest area if there is one.
- **A store mapped twice is shown once.** Some stores are in OpenStreetMap as a point and again as their building. Two stores of one chain within 25 m of each other are taken for one store, and the one with opening hours is kept.
- **Chains are told apart by the brand and name tags.** A store with neither gets the plain C badge.
- **Until the job has run once on the main branch, there is no file**, and the layer says "Not available".

Other kinds of place can be added in one spot: `SHOP_CATEGORIES` in `extension/viewer/shops.js` lists each kind with its OpenStreetMap tags and its badge, and both the viewer and the job that builds the file read that list.

## Blossom layer

Switch **Blossom** on in the toolbar to see where cherry trees are: how each spot should look on a day you choose, today to begin with, or any day you pick in the legend. (**Autumn** shows what the places themselves report instead: see [Autumn colours](#autumn-colours). Up to version 0.12 it showed ginkgo and maple spots from OpenStreetMap in the same way, but OpenStreetMap knows too few of them. Up to version 0.9 the two were one layer, Seasons; if that was on, Blossom is now.) Each spot is a dot with a pink ring. The dot is bigger and brighter the nearer the spot is to its best on that day, pale before, dull after, and small and grey out of season. Zoomed out to the whole country only the spots in season are drawn, so the blossom shows as a band moving up Japan as you change the day. The legend counts how many spots are in full bloom.

Click a dot for the estimated dates (first flowers and full bloom), what they were worked out from, and how the spot is known.

**Where the spots come from.** [OpenStreetMap](https://www.openstreetmap.org/copyright), in three ways:

- Trees and rows of trees mapped with their species. A single tree on a street corner is not somewhere to ride to, so they are counted in squares of about 250 m, and a square with five or more becomes one spot.
- Single trees with a name of their own, such as 三春滝桜.
- Parks, gardens, sights and viewpoints whose name says what they are known for (千本桜公園, 紅葉谷, 三春の滝桜). The trees there are not mapped, so the popup says the place is only "named for" them. Left out: names of districts that merely hold the word (桜ヶ丘, 桜島, もみじ台), other plants named after cherries (芝桜, moss phlox; 秋桜, cosmos; 桜草, primrose), and trees named for their maple-like leaves (モミジバフウ, the sweetgum; モミジバスズカケノキ, the London plane). The Japanese name decides: an English name is only read where there is no Japanese one, because romanised names hide the district names (Sakuragaoka Park).

**Where the dates come from.** The [Japan Meteorological Agency](https://www.data.jma.go.jp/sakura/data/index.html) watches one sample tree in each of 58 cities and publishes, for cherry blossom, maple and ginkgo, the usual date (the 1991 to 2020 average) and this season's date once it has happened. For a spot, the viewer takes the nearest three cities within 200 km, nearer ones counting for more, and moves the date for the difference in height between the city and the spot: 2.5 days later for each 100 m up for blossom, 2.5 days earlier for autumn colour. If the cities nearby were early or late this season, the spot is moved by as much. The spot's height is read from the [elevation tiles](https://maps.gsi.go.jp/development/demtile.html) of the Geospatial Information Authority of Japan when the spots file is built.

What to keep in mind:

- **The dates are worked out, not reported.** Nobody looks at each spot: its stage comes from the nearest of 58 cities and the spot's height. The legend and each spot's popup link to [tenki.jp](https://tenki.jp/sakura/) for what the places themselves report.
- **The dates are a rule of thumb.** Expect several days either way, more in the mountains and far from any of the 58 cities. A valley, a north slope, the species of cherry and the weather of the last fortnight all move the real date. The popup says "about" for that reason.
- **Out of season, and for years ahead, the dates are the usual ones.** This season's observations move this season only, and only once the cities nearby have reported.
- **OpenStreetMap knows a small share of the trees.** Where nobody has mapped the species, or the park's name does not give it away, there is no dot. No dot does not mean no blossom. On 1 December 2026 the build found about 2,700 spots in all of Japan: about 2,050 for cherry (more than half of them groups of mapped trees, the rest named trees and named places), 430 for ginkgo and 190 for maple. Autumn colour was the thinnest, few maples being mapped by species, which is why the Autumn layer now shows tenki.jp's places instead. The ginkgo and maple spots and dates are still built, but nothing shows them.
- **A park named for its cherry trees may have three of them.** The name is all the layer has to go on there. The name rules were tuned on the real list once, on 1 December 2026; some wrong places will still be in and some right ones out.
- **Okinawa and Amami, and the north and east of Hokkaido, have their own cherries** (ひかんざくら, which opens in January, and えぞやまざくら). Spots there take their dates only from cities that watch the same tree. In Okinawa the dates are not moved for height, because that cherry opens in the hills first.
- **The spots are up to a month old and the dates up to a day old.** Two jobs in this repository rebuild them (see [Development](#development)). Until both have run once on the main branch, the layer says "Not available".

Other kinds of tree can be added in `SEASON_KINDS` in `extension/viewer/seasons.js`, if the agency publishes dates for them.

## Autumn colours

[tenki.jp](https://tenki.jp/kouyou/) (the Japan Weather Association) publishes, for several hundred well-known places, what each place itself reported that day: still green (青葉), starting to turn (色づき始め), at its best (紅葉見頃), starting to fade (色あせ始め) or fallen (落葉). It updates them during the day (the listing on 2 December 2026 said 09:00, on 1 December 15:00).

Switch **Autumn** on in the toolbar (or **Autumn colours** in the Layers panel on Strava) to show them as maple leaves in the state's colour: green, yellow, red, brown or grey, the places at their best a little larger and on top. They are today's reports, so there is no day to pick. (Up to version 0.12 they were a tick box inside the autumn legend, over estimated dots; that tick box is gone, and the layer's switch now reads tenki.jp.) Click a leaf in the viewer, or hover over it on Strava, for its name, its town, what it reported and when, and its usual best weeks; the viewer's popup links to the place's page on tenki.jp.

How it works, and why this way:

- **Your own browser reads tenki.jp's pages**, inside the extension, when the layer is switched on. tenki.jp's terms (revised 2024-06-20) allow private use and reading with a browser, and do not allow its content to be copied out, republished, or collected by other programs. So no job in this repository reads tenki.jp, and nothing read from it is published anywhere: it stays in the extension's storage on your computer. This is for one person's own riding; it is not something to share.
- **Only the prefecture in the middle of the map is read**, once the map is zoomed in to 7 or closer and has been still for a moment: its listing pages (one to three; Hokkaido has four listings), one a second. A prefecture is read again after three hours. Requests carry no cookies and no `Referer`.
- **Where each place is comes from tenki.jp's own map** on the first listing page, which gives every place's position, name and state. A place missing from that map is the exception: its own page is read once for its address, which is looked up with the address search of the Geospatial Information Authority of Japan (the search 地理院地図 uses). A place that still cannot be found is left off the map, counted in the legend, and tried again a week later; a failed connection is simply tried again at the next reading.
- **Which prefecture is in the middle of the map** comes from GSI's reverse lookup, asked once for each square of about 10 km and kept. Where the middle of the square is at sea (宮島, 寒霞渓 and other places by the coast), points near its corners are asked, the nearest first; a square that is all sea is asked again after a week.

What to keep in mind:

- **The reading of tenki.jp's pages was checked against the live pages on 1 December 2026** (Tokyo, Kyoto and Hokkaido: every place, name and town right), and all 49 listings' numbers match. The automated tests use made-up places in the same layout, never tenki.jp's own pages. If tenki.jp changes its pages, the legend says "tenki.jp could not be read" or a prefecture shows no reports; `extension/lib/autumn-reports.js` is the file to update. A page that does not name the prefecture asked for is refused, so a change of tenki.jp's numbering shows as an error, not as the wrong places.
- **Blossom reports are not read yet.** tenki.jp's cherry blossom pages are a different layout and are out of season until February.
- **Okinawa has no autumn colour pages** on tenki.jp.

## Street View

Click anywhere on the map and a small popup offers **Street View here**. It opens Google Maps' Street View at that spot in a new tab. When the spot is on the route, the view faces the way the route runs. Google shows the panorama nearest to that spot, so a click a little off a road still lands on it.

Google does not allow Street View images to be drawn on a map that is not Google's, so the viewer only links to them. The link uses Google's documented [Maps URLs](https://developers.google.com/maps/documentation/urls/get-started#street-view-action) format and needs no key.

## Layers on Strava's map

On Strava's map pages (the route builder at `https://www.strava.com/maps/create`, and the other pages under `/maps`), a **Layers** button sits in the map's top right corner. It opens a small panel with the viewer's layers, drawn straight onto Strava's map while you plan:

- **Road traffic**: main roads coloured by vehicles a day, with expressways dashed. On Strava's map each road is a see-through line of round dots down its middle, so the road, your route and the heatmap show between the dots. **Draw as** offers two more looks, both from zoom 12 with one line down the middle further out: **Dotted pair**, a line of dots on each side of the road, and **Lines**, a thin solid line on each side (the look of versions 0.11 to 0.13). The **Strength** slider sets how strong they look, and the **Colour** buttons pick pink (the first choice, which stands apart from Strava's blue heatmap and orange route), purple, green, brown or black. Hover over a road to see its name and count. The tiles come from one large file on shi-works.com, read a piece at a time. Its server sometimes answers the first request in a while with the whole file instead of the piece asked for; since version 0.17 that answer is stopped and the piece asked for again, so the roads no longer fail to load or drop out of an area while you move the map.
- **Rain radar**: JMA's rain for the past hour and the next hour's forecast, with a time slider and **Now** to jump back to the newest picture. It refreshes every 2½ minutes while on.
- **Wind forecast**: the flowing wind of the [Wind layer](#wind-layer), with the same three-day time slider, drawn over Strava's map. Hover over the map for the speed, direction and gusts nearby. The headwind and tailwind along a route are in the viewer only, for now: open the route's GPX there.
- **Shops**: convenience stores (a letter per chain) and michi-no-eki. Hover over a badge to see its name and opening hours.
- **Cherry blossom**: cherry spots, coloured by how they look on the day chosen (today unless you pick another), with how many are in full bloom. Hover over a dot for its name, stage and usual dates.
- **Autumn colours**: a maple leaf for each place near the middle of the map that reports to tenki.jp, coloured by what it reported today. Hover over a leaf for its name, state and usual best weeks (see [Autumn colours](#autumn-colours)).

The panel remembers which layers were on, and whether it was open, for the next visit. Clicks on the map stay Strava's, so placing route points works as before; the layers only answer the mouse hovering.

**Street View from Strava's map**: hold **Option** (Alt on Windows and Linux) and click a spot on the map. Strava never sees that click, so no route point is added; instead a small box offers **Street View here** and **Google Maps here** for that spot, each opening Google Maps in a new tab. Escape or any other click closes it. This works with or without any layer on, as long as the **Layers** button is there.

How it works: Strava's map pages carry a see-through MapLibre map on top of Strava's own map, kept in step with it, which the page offers to add-ons as `window.strava.maps.getMap()`. The layers go on that map, so they sit on top of Strava's map and route; the rain is see-through for that reason. Strava's page only moves that map once the zoom has changed, and a step behind on each zoom, so the extension sets its zoom from Strava's own map scale instead and the layers line up from the start. The layers' data is fetched by the extension's background script, not by Strava's page (see [Privacy](#privacy)).

This was checked on Strava's real route builder on 2026-12-01, signed out, in Firefox 161 and in Chromium: all four layers drew on the right roads, shops and spots, followed zooming and panning, and the hover notes worked. **Not yet checked: the signed-in pages**, so say if the panel is in the way of something there. If Strava stops offering the add-on map, the **Layers** button simply does not appear. `extension/content/strava/layers.mjs` is the panel and the data, and `extension/content/strava/layers-page.js` the part that talks to Strava's map.

## Google Maps here

Google's map cannot be used as a base map in Strava's route builder or in the viewer: Google only allows its map through its own pages and API. So the extension offers the next best thing, a quick way to flip to Google Maps at the same place, to check shops, opening hours and photos, and flip back.

- **On Strava's map pages** (`https://www.strava.com/maps`, the route builder and the heatmap), a small **Google Maps here** button sits in the bottom right corner. It opens Google Maps in a tab beside Strava's, centred where Strava's map is looking and at the same zoom. Click it again after moving the map and the same Google Maps tab moves there, so there is only ever one. If you went on from Google Maps to another site in that tab, say a shop's own page, that page is left alone and a new Google Maps tab opens.
- **In the viewer**, the popup for a clicked spot has **Google Maps here** under **Street View here**. It opens Google Maps centred on that spot at the viewer's zoom.

Both use Google's documented [Maps URLs](https://developers.google.com/maps/documentation/urls/get-started#map-action) format, which needs no key.

The button reads where Strava's map is looking from the end of the page address, where Strava keeps it (`#12.5/36.01/139.15`: zoom, latitude, longitude). For the first few seconds after a page loads, before Strava has written it there, the button goes by the map tiles the page loaded last, which is rougher. If neither says, a note by the button asks you to move the map a little and try again.

This was checked on Strava's real pages on 2026-12-01, signed out, in Chromium: the position, the zoom, and that Google Maps opened at the right place. **Not yet checked: the signed-in pages and Firefox**, so say if the button is in the way of something there. `extension/content/strava/google-maps.js` places the button, and `extension/lib/google-maps.js` works out the place.

## Open in Strava

**Open in Strava** in the viewer's toolbar opens Strava's route builder (`https://www.strava.com/maps/create`) in a new tab and loads the route into it through Strava's own GPX upload, as if you had clicked the upload button and picked the file. Strava does not keep it until you click **Save** there, so routes you only look at stay out of your Strava account.

- You need to be signed in to Strava in the same browser. If Strava asks you to sign in first, the route waits for that tab for 10 minutes and loads when the route builder opens.
- Each route loads once. Reloading the route builder after it loaded does not load it again. If it could not load (say Strava showed a sign-in instead), reloading the route builder tries again.
- Strava's page is not ours, so the extension looks for its upload control by what it is called ("Upload", "Import", "GPX"). If Strava redesigns the page and the control cannot be found within 20 seconds, a note on the page says so, and you can upload the file by hand. `extension/content/strava/page-import.js` is the file to update then.

## Privacy

- Route files are stored only in the extension's local storage on your computer. The ten most recent are kept and older ones are deleted.
- The only network requests the viewer makes are for map tiles, to the Geospatial Information Authority of Japan or OpenStreetMap, depending on the base map. Those servers see which area you are looking at.
- Nothing is sent to Google unless you follow a **Street View here** or **Google Maps here** link or click the **Google Maps here** button on Strava, which open Google Maps at that spot.
- On Strava's map pages the extension adds its button and reads two things, only when the button is clicked: the end of the page address, and the addresses of the map tiles the page loaded last, without the part after `?`. They go to the extension's background script to work out the place, and nowhere else. It reads nothing from your Strava account or routes. Before moving the Google Maps tab it opened, the extension looks at that one tab's address, to leave it alone if it no longer shows Google Maps.
- On Strava's map pages, the layers' data (traffic tiles, rain pictures, the shops and seasons files, and the autumn colour reports with their two lookups) is fetched by the extension's background script, from the same hosts as in the viewer and nowhere else, with no cookies and no `Referer`. Strava's page never contacts those hosts, and they are not told about Strava. Nothing is fetched while all layers are off. The extension reads only the map's position from Strava's page, to keep the layers in step.
- While the traffic layer is switched on, the viewer also requests traffic tiles from `shi-works.com`, which then sees the area too. Nothing is requested from it while the layer is off.
- The first time the shops layer is switched on, the viewer downloads one file for all of Japan from `raw.githubusercontent.com` (this repository's `data` branch). GitHub sees that request, but nothing in it says which area you are looking at.
- The first time the blossom layer is switched on, the viewer downloads two files for all of Japan from the same place. Again nothing in the request says which area you are looking at, or which day. The weather agency and the elevation tiles are only read by the jobs that build those files, never by the viewer.
- While the autumn layer is switched on, the viewer, or on Strava the extension's background script, reads tenki.jp's autumn colour pages for the prefecture in the middle of the map, and asks the Geospatial Information Authority of Japan (`mreversegeocoder.gsi.go.jp`) which prefecture a point is in, and, for the rare place missing from tenki.jp's map, where its address is (`msearch.gsi.go.jp`). The point sent is the middle of a square of about 10 km, or near one of its corners where the middle is at sea, not the exact place you are looking at. tenki.jp sees which prefecture you are looking at; GSI sees that square and those few addresses. What is read is kept in the extension's storage on your computer. Nothing is requested from either while the layer is off.
- While the wind layer is switched on, the viewer, or on Strava the extension's background script, asks `api.open-meteo.com` for the forecast at points on a 5 km grid (or coarser, zoomed out) over the area on screen, and along the route open in the viewer. Open-Meteo sees those points, and so roughly where you are looking and where the route goes, but not the route itself or its times. Nothing is requested from it while the layer is off.
- While the rain layer is switched on, the viewer requests rain pictures and their time list from `www.jma.go.jp`, the Japan Meteorological Agency, which then sees the area too. Nothing is requested from it while the layer is off.
- Requests for OpenStreetMap tiles carry the header `User-Agent: RoutePlannerTools/<version> (+https://github.com/andrewdarmawan/route-planner)` instead of the browser's own. OpenStreetMap's [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) asks apps to identify themselves this way, and refuses tiles otherwise. Only the viewer's own requests are changed.
- **Open in Strava** sends the route to Strava only when you click it. The extension hands the route only to the Strava tab that button opened. Inside that tab it passes the route to Strava's page as a message, so scripts running on Strava's page could see it too.
- Installing the extension asks only for `www.strava.com` (the Strava buttons and layers) and `tile.openstreetmap.org` (to name the app on tile requests, above). The other map and data hosts answer any site's requests, so they need no permission.
- **Open GPX files here automatically** is off on a new install. Ticking it in the viewer asks the browser for two more permissions: to see your downloads, and access to all websites, which it needs to fetch a download again from the site it came from and to notice GPX files built inside a page. Unticking it gives both back. (Firefox may then also drop `tile.openstreetmap.org` on a copy updated from version 0.15 or earlier, because it counted it as covered by all websites; the viewer then shows an **Allow** button for it. Without access to all websites the browser also hides the Google Maps tab's address, so **Google Maps here** moves that tab for as long as it is open, even if you have browsed elsewhere in it.) While it is granted, a page script on every site wraps one browser function (`URL.createObjectURL`), looks at the first 4 KB of text-like blobs, and passes on a blob only if it is a GPX file. It ignores images, video, audio, fonts, PDFs and archives. The extension accepts such a file only from a page of the site that made it. Without it, files can still be dropped in or chosen.
- Switching **Autumn** on asks the browser, once, for access to `tenki.jp`. On Strava a page content script cannot ask, so the Layers panel offers an **Allow tenki.jp** button that opens a small page of the extension's that does.

## Map credits

The map shows the credit for whatever is on screen, in its bottom right corner.

- Geospatial Information Authority of Japan tiles are credited as 「地理院タイル」, linked to [GSI's tile list](https://maps.gsi.go.jp/development/ichiran.html).
- The aerial photo is made from Landsat 8 images at zoom levels 9 to 13, and GSI asks for those sources to be named, so the credit grows to include them at those zooms.
- GSI's tiles at zoom 8 and below are built from other organisations' data and each needs a longer credit of its own. The viewer does not use them: zoomed out that far, it draws OpenStreetMap instead, with OpenStreetMap's credit.
- The traffic layer is credited as 「出典：国土交通省 令和3年度 全国道路・街路交通情勢調査」 with a note that the tiles were converted by shiwaku and are shown processed, which is what the Public Data License asks for.
- The shops layer is credited as © OpenStreetMap contributors, linked to OpenStreetMap's copyright page, as its Open Database License asks. The data file on the `data` branch carries the same notice.
- The blossom and autumn layers are credited three ways: © OpenStreetMap contributors for the spots; 「出典：気象庁ホームページ「生物季節観測の情報」を加工して表示」 for the dates, which JMA's terms ask for; and 「標高：国土地理院 標高タイルを加工して作成」 for the heights. The data files on the `data` branch carry the same notices.
- The wind layer is credited as "Wind: Open-Meteo.com (JMA MSM), CC BY 4.0", which Open-Meteo's [licence](https://open-meteo.com/en/licence) asks for.
- The rain layer is credited as 「出典：気象庁ホームページ「雨雲の動き」を加工して表示」. JMA's [terms](https://www.jma.go.jp/jma/kishou/info/coment.html) ask for the source to be named and for a note when the content is processed, and drawing it see-through over another map is treated as that here.

## Chrome

The Chrome version is the same code. `npm run build:chrome` copies `extension/` to `dist/chrome` and writes Chrome's manifest from the Firefox one (`scripts/chrome-manifest.mjs`), so permissions and scripts are still listed in one place. What differs:

- **The background script is a service worker**, which Chrome stops after about half a minute with nothing to do and starts again when a download finishes or the viewer asks for something. Everything it needs to remember is in storage, so nothing is lost when it stops.
- **The OpenStreetMap `User-Agent` is set by a rule**, not by code that runs on each request. Chrome no longer lets ordinary extensions change requests as they leave, so the extension registers one `declarativeNetRequest` rule for tile requests from its own pages. The permission list has `declarativeNetRequestWithHostAccess` in place of `webRequest` and `webRequestBlocking`.
- **It asks for `unlimitedStorage`.** Chrome otherwise caps an extension's storage at 10 MB, which two or three long recorded rides fill, and after that no further download would open.
- **`data:` downloads usually cannot be read back**, as the table under [How a download reaches the viewer](#how-a-download-reaches-the-viewer) says. The viewer asks for the file instead of showing the part Chrome hands over. Downloads from links and from pages that build the file (the common cases) work as in Firefox.
- **Icons are PNG files**, drawn from `extension/icons/icon.svg` by `npm run icons`.
- **Google Chrome will show "Developer mode extensions" as a reminder** now and then. That is expected for an extension that is not from the Chrome Web Store.

This has been tested in Chromium by the automated test, not yet by hand in Google Chrome.

## Keeping it installed

Release Firefox only keeps add-ons that Mozilla has signed. Signing is free, and as an *unlisted* add-on it is signed for you alone: it is never shown on addons.mozilla.org. Three routes work:

- **Let GitHub sign it (recommended).** Once set up, every new version that lands on `main` is signed, and an installed copy updates itself.

  1. Open <https://addons.mozilla.org/developers/addon/api/key/>, accept the developer agreement if asked, and click **Generate new credentials**. It shows a **JWT issuer** (like `user:12345:678`) and a **JWT secret**.
  2. In this repository on GitHub, open **Settings > Secrets and variables > Actions** and add two repository secrets: `AMO_JWT_ISSUER` with the issuer and `AMO_JWT_SECRET` with the secret.
  3. Open **Actions > Sign the Firefox add-on** and click **Run workflow** (only needed the first time; after that it runs by itself). Mozilla's checks usually take a few minutes.
  4. Open the newest `firefox-v…` release under **Releases**, click the `.xpi` file, and let Firefox install it. If the temporary copy from `about:debugging` is still loaded, remove it first.

  After that, when a change with a higher version number is merged, the workflow (`.github/workflows/firefox-sign.yml`) signs it, puts it on a new release, and updates `firefox-updates.json` on the `data` branch. The manifest's `update_url` points there, so Firefox picks up the new version by itself within about a day, or at once from **about:addons > gear menu > Check for Updates**. Saved routes and settings are kept. A merge that does not raise the version signs nothing. The releases are public like the rest of the repository, but the add-on stays off addons.mozilla.org.

- **Sign it on your Mac.** You need Node.js (`brew install node`, or the installer from <https://nodejs.org>) and a free Mozilla account.

  1. Get the JWT issuer and secret as in step 1 above.
  2. On macOS, save both in the login Keychain once. Each command asks for the value, so it never lands in your shell history:

     ```sh
     security add-generic-password -U -a "$USER" -s route-planner-amo-issuer -w
     security add-generic-password -U -a "$USER" -s route-planner-amo-secret -w
     ```

     Elsewhere, set `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` for the run instead.
  3. In this folder, run:

     ```sh
     npm install
     npm run sign
     ```

     Mozilla's automatic checks usually take a few minutes. The signed `.xpi` lands in `dist/`.
  4. Open the `.xpi` in Firefox (**File > Open File…**, or drag it onto a Firefox window) and click **Add**. If the temporary copy from `about:debugging` is still loaded, remove it first.

  To update later, pull the newer version and run `npm run sign` again, then open the new `.xpi`: Firefox replaces the installed copy and keeps your saved routes and settings. Each signed version must be new, so a version number that was signed before is refused; raise `version` in `extension/manifest.json` and `package.json` if you changed something yourself. The add-on's id (`route-planner@andrewdarmawan.github.io`) must stay the same, or Firefox treats it as a different add-on. Use this or GitHub, not both for the same version: Mozilla takes each version once, so a version signed here leaves the workflow unable to sign it.

- **Use Firefox Developer Edition.** Set `xpinstall.signatures.required` to `false` in `about:config`, run `npm run build`, and install the zip from `dist/` through `about:addons`.

## Development

```sh
npm install        # also needed before the commands below
npm test           # unit tests: GPX parsing and totals, saved routes, the background script, the map extras
npm run test:e2e   # loads the extension into Firefox and downloads test files
npm run test:e2e:chrome   # builds the Chrome version, loads it into Chromium and does the same
npm run lint       # checks the extension with Mozilla's web-ext
npm run start      # runs Firefox with the extension loaded and live reload
npm run build:chrome      # writes dist/chrome for Chrome's "Load unpacked", and a zip of it
```

The end-to-end test needs Firefox and geckodriver. Set `FIREFOX_BIN` and `GECKODRIVER` to choose them. It runs headless by default; set `HEADED=1` to watch it, which is also needed where headless Firefox has no WebGL for the map.

The Chrome test needs a Chromium that still accepts `--load-extension`, which Google Chrome itself no longer does. `npx playwright install chromium` downloads one; set `CHROME_BIN` to use another. Besides the downloads, it stops the service worker between steps to check that nothing depends on it staying awake, and points OpenStreetMap's tile host name at the test website to read the `User-Agent` that host would be sent.

MapLibre GL JS and PMTiles are copied into `extension/vendor/` so the extension loads without a build step. After changing a version in `package.json`, run `npm run vendor`.

The traffic layer reads its tiles from the address in `extension/viewer/traffic.js`. To try another copy without editing code, run `localStorage.setItem('traffic-url', 'https://…/file.pmtiles')` in the viewer page's console and reload. The tests use this to read `test/fixtures/traffic-sample.pmtiles`, a few made-up roads with the real tiles' layer and property names; `test/fixtures/make-traffic-sample.py` rebuilds it.

The shops layer reads its file from the address in `extension/viewer/shops.js`, and `localStorage.setItem('shops-url', 'https://…')` points it at another copy. `.github/workflows/shops-data.yml` builds the file: it downloads the Japan extract, keeps the wanted places with `osmium`, and `scripts/shops/build.mjs` writes the file, refusing to if a chain has far fewer stores than expected. On a pull request the job builds the file and attaches it to the run without publishing it. The top of `scripts/shops/build.mjs` has the commands to run it by hand.

The blossom and autumn layers read two files, whose addresses are in `extension/viewer/seasons.js`; `localStorage.setItem('seasons-spots-url', 'https://…')` and `'seasons-dates-url'` point it at other copies. The spots file is built by the same monthly job as the shops, from the same extract: `scripts/seasons/build.mjs spots` counts the trees, looks up heights (reusing the ones in the published file, so only new spots are asked of the elevation tiles) and writes the file. If the elevation tiles cannot be read, or two known heights (Mount Fuji's summit and Tokyo Station) do not read right, the file is written without heights and the run shows a warning. The dates file is built by `.github/workflows/seasons-dates.yml` at 09:40 Japan time each day: `scripts/seasons/build.mjs dates` reads the agency's six pages and refuses to write a file with far fewer cities than expected. It publishes only when something has changed. Both jobs put their files on the `data` branch in one commit that replaces the last, each carrying over the other's files. GitHub switches scheduled jobs off in a repository with no activity for 60 days, and sends an email when it does.

The rain layer has the same kind of override: `localStorage.setItem('rain-url', 'https://…')` replaces `https://www.jma.go.jp/bosai/jmatile/data/nowc`. The end-to-end test uses it to stand in for JMA with its own time lists and tiles.

The wind layer's override is `localStorage.setItem('wind-url', 'https://…/v1/forecast')`, which replaces Open-Meteo's forecast address. The test website stands in with a steady north wind.

On Strava's pages the layers read their addresses from the extension's storage instead: `stravaLayerUrls` in `storage.local`, as `{traffic, rain, shops, seasonsSpots, seasonsDates, reports, geocoder, reverseGeocoder, wind}`. The Chrome end-to-end test sets it to its own stand-ins.

### Layout

```
extension/
  manifest.json
  background.js          watches downloads and opens the viewer
  content/               the page scripts that notice GPX blobs
  content/strava/        scripts on Strava's map pages: loading a route into its upload, the "Google Maps here" button, the layers
  lib/strava-layers.js   the layers on Strava's map: tile addresses, and fetching their data (background)
  lib/strava.js          "Open in Strava": hands a saved route to the route builder tab (background only)
  lib/google-maps.js     Google Maps links, and working out where a map page is looking
  lib/google-maps-tab.js "Google Maps here" on Strava: opens and moves the one Google Maps tab (background only)
  lib/store.js           reading saved routes and settings, from any page
  lib/routes.js          changing the saved routes (background script only)
  lib/captures.js        GPX files noticed in pages, held until the browser closes (background only)
  lib/messages.js        answering messages in a way both browsers accept (background only)
  lib/osm-identity.js    names the app to OpenStreetMap's tile servers (background only)
  viewer/                the viewer page: map, totals, profile, GPX parsing
  viewer/traffic.js      the traffic layer: its data, bands, colours and map layers
  viewer/overlays.js     the traffic switch and legend, and the popup for a clicked spot
  viewer/rain.js         the rain layer: where its pictures come from and how its times are read
  viewer/rain-layer.js   the rain switch, time slider and legend, and loading the pictures
  viewer/wind.js         the wind layer: the forecast, the grid of places asked about, and the wind along a route
  viewer/wind-layer.js   the wind switch, time slider, legend, flowing wind and route colours
  lib/wind-flow.js       the flowing wind: the colour wash and the streaks, drawn over a map
  lib/wind-swatch.js     a wind speed band's colour, for the legends
  viewer/shops.js        the shops layer: its kinds of place, chains and badges, and reading the data file
  viewer/shops-layer.js  the shops switch, legend and badges on the map
  viewer/seasons.js      the blossom and autumn layers: which trees count, dates for a spot, how a spot looks on a day
  viewer/seasons-layer.js each of the two layers' switch, day picker and dots on the map
  viewer/credits.js      the OpenStreetMap credit the base map and the layers share
  viewer/dom.js          small page helpers the viewer's modules share
  viewer/streetview.js   the Street View link
  vendor/maplibre/       MapLibre GL JS (BSD-3-Clause)
  vendor/pmtiles/        PMTiles (BSD-3-Clause), with the part of fflate it uses (MIT)
scripts/                 copying the vendored libraries, the Chrome build and its manifest, drawing the PNG icons
scripts/shops/           building the shops data file from an OpenStreetMap extract
scripts/seasons/         building the blossom and autumn spots (OpenStreetMap, elevation tiles) and dates (the weather agency's pages)
.github/workflows/       the monthly job that rebuilds the shops and spots files, and the daily one for the dates
test/
  unit/                  Node tests, with a stand-in for the browser's extension API
  e2e/                   Firefox test (run.mjs), Chrome test (chrome.mjs) and their test website (site.mjs)
  fixtures/              sample GPX files
```

## Known limits

- Climbing totals smooth the elevation over 50 m and ignore changes under 2 m, so they will differ a little from Strava and other tools.
- Files without elevation data show no profile yet.
- Private windows are ignored.
- The traffic layer has been tested against made-up tiles with the real layout, not yet against the real tile host.
- The automated tests give the shops layer a small made-up data file. The real data (about 50,000 places) was built and looked at in the viewer by hand on 2026-12-01 (see [Shops layer](#shops-layer)).
- The automated tests give the blossom layer small made-up data files, and test the reading of the weather agency's pages against pages written to match the real ones. The real pages, the real elevation tiles and the real OpenStreetMap extract were first read by the build jobs on 2026-12-01: 58 cities for cherry, 51 for maple and 47 for ginkgo, and all but two spots got a height. The review of that change checked the dates, the cities' positions and a sample of heights against the sources, went through the spots' names, and looked at the real data in the viewer in Chromium (see [Blossom layer](#blossom-layer)).
- The automated tests read the autumn colour reports from made-up pages in tenki.jp's layout. The reading was checked against the live pages by hand on 2026-12-01 (see [Autumn colours](#autumn-colours)).
- The automated tests use a stand-in for Open-Meteo that gives a steady north wind. The real forecast was read by hand on 2026-12-14; the container the layer was built in had used up its own daily allowance with Open-Meteo, so the layer itself has not drawn real wind yet (see [Wind layer](#wind-layer)).
- The automated tests use a stand-in for JMA's site. The rain layer was checked against the real one by hand on 2026-12-01 (see [Rain layer](#rain-layer)).
- **Google Maps here** on Strava was checked on the real pages signed out, in Chromium. The signed-in pages and Firefox have only been tested on a stand-in for Strava's page (see [Google Maps here](#google-maps-here)).
- OpenStreetMap asks that its tiles are not downloaded in bulk. The viewer only loads what is on screen, so this is fine for looking at routes.
- In Chrome, a file downloaded from a `data:` address is not opened automatically (see [Chrome](#chrome)).
