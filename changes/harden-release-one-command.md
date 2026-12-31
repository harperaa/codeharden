---
section: changed
---

- **A CodeHarden release runs to the end by itself.** `scripts/harden/release.sh --publish` makes the release and starts one workflow, "Release CodeHarden", which publishes the npm package, the desktop installers and the GitHub release, and then checks what people get. Nothing waits for a person once the owner's words asked for that release, npm's second factor included; a general yes to finish the work doesn't start one. The workflow signs and publishes only a tag on `harden` whose code passed CI, CodeQL and the end-to-end run. Run again after a stop, it goes on where it was and publishes nothing twice. Asking for a person's approval stays possible. Steps and the one-time setup: `docs/codeharden-release.md`.
- **A manager needs your words for a release to allow more cards.** An agent's card that runs a GitHub workflow again, or starts one by its number or through GitHub's API as a release, now counts as releasing.
- **The npm package carries provenance.** npm accepts it from that workflow alone, without a stored token, and shows which repository and commit it was built from.
