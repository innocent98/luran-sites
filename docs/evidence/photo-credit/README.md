Real render of the `store-fashion` corpus bundle with its hero picture set to an `images.unsplash.com` address, served through the renderer's own `documentResponse` with the pinned CSP and loaded in Chromium, with BOTH an Unsplash and a Pixabay `photoCredits` entry in the by-host body (names and links are placeholders). The Unsplash CDN was stubbed with a gradient so the capture does not depend on the network.

- `home.html`: the served homepage. No `Photos:`, no credit element, no photographer or Unsplash/Pixabay link.
- `hero-bottom-hovered.png`: the bottom of the hero picture with the pointer over it: nothing appears.
- `footer.png`: the page footer, with no photo credit line.
