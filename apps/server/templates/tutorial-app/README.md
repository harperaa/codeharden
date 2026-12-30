# Little list

A small to-do list. It runs in the browser and keeps its tasks there: no account, no server, nothing to install.

```
node dev-server.mjs   # open the address it prints; the page reloads when a file changes
node --test           # check that everything still works
```

- `index.html` is the page and `style.css` its look. Every colour is at the top of `style.css`.
- `app.js` shows the list and answers to clicks and keys.
- `list.js` holds what the list can do, apart from the page, so `tests/` can check it.
- `dev-server.mjs` shows it on this computer. It isn't part of the app: any web host can serve the other files.

[VISION.md](VISION.md) says where it is going. A factory works from it.
