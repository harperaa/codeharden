---
section: changed
---

- **A CodeHarden release runs to the end by itself.** `scripts/harden/release.sh --publish` makes the release and starts one workflow, "Release CodeHarden", which publishes the npm package, the desktop installers and the GitHub release, and then checks what people get. Once a release was asked for, nothing waits for a person, and npm asks for no second factor. The workflow signs and publishes only a tag on `harden` whose code passed CI, CodeQL and the end-to-end run. Run again after a stop, it goes on where it was and publishes nothing twice. Asking for a person's approval stays possible. Steps and the one-time setup: `docs/codeharden-release.md`.
- **More approval cards count as a release.** A manager needs words of yours that cover a release to allow an agent's card that runs a release workflow again or starts one through GitHub's API, or that gives only a number and doesn't say which workflow it is. Running CI again stays an ordinary card.
- **The npm package carries provenance.** npm accepts it from that workflow alone, without a stored token, and shows which repository and commit it was built from.
