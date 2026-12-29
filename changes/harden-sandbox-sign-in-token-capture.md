---
section: fixed
---

- **The subscription token from "Make one…" no longer has to be copied by hand.** `claude setup-token` breaks its long token over two or three lines in the terminal, and a copied line break reached the token field as a space, so the saved token didn't work. When the command has printed the token, Settings › Sandboxes › Provider sign-in now reads it from the terminal and opens **Set…** with it filled in (masked, with its length shown): check it and press Save. The terminal opens wider, so the token usually fits on one line. If what was printed can't be read whole, the dialog says so and nothing is filled in. Every provider's **Set…** field now also removes spaces and line breaks from a pasted key or token and says it did, and points out a value that doesn't look like a token. The token is read only by the page, in memory, and the sign-in terminal's output is not kept once the dialog closes.
