---
section: fixed
---

- **A Vercel team's plan can be stated when it can't be read.** When the token can't read the team's details (a token scoped to one project can't), CodeHarden treated the plan as unknown: it priced data transfer at the region's rate, which Pro and Hobby don't charge, and capped runs at 45 minutes. The Vercel Sandbox card now shows **Plan: Couldn't be read** with the reason, and lets you choose Hobby, Pro or Enterprise. A stated plan is used for pricing, the run cap and the sizes exactly as a read one, is labelled "stated by you", and is replaced by the real plan as soon as a test reads it; the card says when the two differ. CodeHarden also tries a second documented way to read the plan (the list of the token's teams) before giving up. With neither a read nor a stated plan it stays cautious, as before.
