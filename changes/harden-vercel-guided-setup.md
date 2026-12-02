---
section: changed
---

- **A guided setup on the Vercel Sandbox card.** Settings › Sandboxes › Vercel Sandbox now walks through setup step by step: make a Vercel project used only for CodeHarden's sandboxes (with the command that makes an empty one), copy its Project ID and the Team ID, create a team access token with an expiry, then test, prepare the runner image and set the monthly cap. The guide is open until the backend is set up and stays one click away behind **Setup guide**. Each field now says what its value is for, and links go to Vercel's own documentation.
- **Required and optional settings, apart.** Each cloud backend's card starts with a **Required** checklist in the order it is done (credentials, On, the connection test, an agent's sign-in for sandboxes and, last, the runner image), each item marked done or not, and says **Ready** once all are. Everything else is under **Optional settings**, each with its default stated.
- **Changing the Team ID or the Project ID no longer strands sandboxes.** While this install has sandboxes under the current one, the change is refused and the sandboxes are named, so they can be deleted first; the field warns before. Once it changes, the runner image prepared there is forgotten and prepared again under the new one.
