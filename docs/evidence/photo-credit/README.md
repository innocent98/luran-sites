Real render of the `store-fashion` corpus bundle with its hero picture set to an `images.unsplash.com` address and one Unsplash `photoCredits` entry (photographer name and links are placeholders), served through the renderer's own `documentResponse` with the pinned CSP, loaded in Chromium. The Unsplash CDN was stubbed with a gradient so the capture does not depend on the network.

- `home.html`: the served homepage. No `Photos:` and no `data-luran-photo-credits`; one `<span data-luran-credit>` after the hero `<img>`.
- `hero-bottom-at-rest.png`: bottom of the hero picture, label invisible.
- `hero-bottom-hovered.png`: same view with the pointer over the picture: "Photo by ... on Unsplash" in the bottom-right corner.
- `footer.png`: the page footer, with no photo credit line.
