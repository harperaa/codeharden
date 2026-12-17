---
section: changed
---

- **"What's new" shows every release you skipped.** When an update is offered, the panel now lists the notes of each CodeHarden release after the version you run, up to the offered one, newest first, each under its version and date, all in one scrolling list. Before, it showed only the newest release's notes, so a release in between (for example one published to npm only) went unseen. The notes come from `CODEHARDEN-CHANGELOG.md` as it was at the offered release, read from GitHub where the notes were already read from; a gap of more than 20 releases ends with a link to the full changelog, and when the changelog can't be read the panel shows the newest release's notes as before. The same list is used by npm installs and the desktop app.
