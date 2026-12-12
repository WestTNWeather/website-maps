# West TN Weather website map pictures

This repository makes the still pictures of the maps shown on
[westtnweather.com](https://westtnweather.com).

Every 15 minutes a GitHub Actions job (`.github/workflows/pictures.yml`) runs `render.mjs`. It opens the live
site in a browser, builds each map the same way the site does, waits for the map's data, takes a 1280 x 720
picture, and publishes the pictures with GitHub Pages:

- `https://westtnweather.github.io/website-maps/<map key>.jpg`, for example `w_radar.jpg`
- `index.json`: when the pictures were taken and which maps came out (the website reads this)
- `index.html`: a page to look over every picture

The website shows these pictures in place of loading each live map. If the pictures are missing or more than
an hour old, the website goes back to building the maps in the visitor's browser. Clicking a map on the
website always opens the live one.

The maps themselves live in the website's `index.html`, not here. A website update needs no change in this
repository.
