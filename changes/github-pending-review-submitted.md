---
section: fixed
---

- **A review started as a draft is reported when it is submitted.** GitHub shows the account CodeDen reads with its own pending (draft) reviews, and a pending review keeps its id when it is submitted. The sync counted it as already seen while it was a draft, so its submission never produced a `review.submitted` event: no notice for the project manager and no "changes requested" message to the PR's session. A review now counts as seen only once it was seen submitted.
