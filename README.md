# Data for the GPX viewer

Read by the viewer, built by the workflows in `.github/workflows` on the main branch.
This branch is one commit, replaced each time a workflow has something new.

- `shops-japan.json`: convenience stores and michi-no-eki, from OpenStreetMap.
- `seasons-spots-japan.json`: where cherry, ginkgo and maple trees are, from OpenStreetMap,
  with heights from the elevation tiles of the Geospatial Information Authority of Japan
  (出典：国土地理院 標高タイルを加工して作成).
- `seasons-dates-japan.json`: usual and observed dates of cherry blossom and autumn leaves
  in 58 cities (出典：気象庁ホームページ「生物季節観測の情報」
  https://www.data.jma.go.jp/sakura/data/index.html を加工して作成).

OpenStreetMap data is © OpenStreetMap contributors, available under the Open Database License:
https://www.openstreetmap.org/copyright
