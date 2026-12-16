# Post-quantum git to GitHub: SSH remotes

**Measured** 2026-12-15 from macOS. Re-measure after a macOS, OpenSSH or GitHub change.

Recorded traffic can be decrypted later if its key exchange falls to a future quantum computer ("harvest now, decrypt later"). A hybrid key exchange prevents that. For git with GitHub, only SSH offers one today:

| Transport to GitHub | Key exchange (measured) |
|---|---|
| HTTPS (`github.com`, `api.github.com`, `codeload.github.com`) | Classical `X25519`; a hybrid-only offer is refused. This is GitHub's side, so no client setting changes it |
| SSH (`git@github.com`) | Hybrid `mlkem768x25519-sha256`, **if your client offers it first**. macOS doesn't by default (below) |

So, on your own machine, use SSH remotes for GitHub and make sure your SSH client puts the hybrid algorithm first.

## 1. Put the hybrid algorithm first (macOS)

macOS ships OpenSSH 10.x, which supports `mlkem768x25519-sha256`. But `/etc/ssh/crypto.conf` (from `/etc/ssh/crypto/apple.conf`) sets `KexAlgorithms ^ecdh-sha2-nistp256`, which moves classical P-256 to the front. GitHub then picks `ecdh-sha2-nistp256`.

Add this to the top of `~/.ssh/config`. It is read before the system files, so it wins:

```sshconfig
Host *
  KexAlgorithms ^mlkem768x25519-sha256,sntrup761x25519-sha512
```

- The `^` **puts these first** and keeps every other algorithm, so servers without them still connect.
- Never write a list without `^` or `+`: it would replace the defaults. CodeHarden's own scripts are held to this rule by `scripts/harden/pq-runtime-floor.test.mjs` when that guard is present.
- To limit the change to GitHub, use `Host github.com` instead of `Host *`.

Check it:

```bash
ssh -v -T git@github.com 2>&1 | grep 'kex: algorithm'
# before: debug1: kex: algorithm: ecdh-sha2-nistp256
# after:  debug1: kex: algorithm: mlkem768x25519-sha256
```

The first time you connect, check GitHub's host key against the fingerprints GitHub publishes. The Ed25519 key seen in this measurement was `SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU`.

On **Linux**, OpenSSH 10.0 and newer already put `mlkem768x25519-sha256` first. Run the same check; add the line only if it shows something else. On **Windows**, run the check with the OpenSSH that git uses (`ssh -V`). Releases before OpenSSH 9.9 lack the algorithm; update them rather than adding the line.

## 2. Use an SSH remote

```bash
git remote -v                                         # https://github.com/OWNER/REPO means HTTPS
git remote set-url origin git@github.com:OWNER/REPO.git
git ls-remote origin HEAD                             # works over SSH with your key
```

This needs an SSH key added to your GitHub account (`gh ssh-key add` or GitHub's settings). Local CodeHarden sessions push with the project's own `origin`, so they pick this up. They run git and `ssh` as you, with your `~/.ssh/config`.

## 3. Apple Git and `/usr/bin/curl`

Apple's git and curl use LibreSSL 3.3.6, which offers only classical `x25519` for HTTPS (measured), even to servers that support hybrid. With an SSH remote, git's transport is `ssh`, so this no longer matters for GitHub. For HTTPS downloads to other hosts, prefer Node.js-based tools on Node.js 24.5 or newer, which offer `X25519MLKEM768` first. Measure any other client before relying on it.

## Where HTTPS stays

These use HTTPS on purpose and stay classical until GitHub turns on hybrid key exchange for HTTPS:

- `gh` and the GitHub API (CodeHarden's polling, pull requests, releases). `gh` itself offers the hybrid group; GitHub's side is classical.
- The cloud sandbox git broker. Credentials are brokered only for `https://github.com`, so a sandbox clones and pushes over HTTPS even when your local remote is SSH. That keeps your SSH key on your machine.
- The upstream sync and release scripts' anonymous reads of upstream (`scripts/harden/`): public data, no key needed.
- GitHub Actions workflows (`actions/checkout`).

## What this does not protect

- The data itself. A hybrid key exchange protects data in transit, not your repository at rest or on GitHub, a stolen SSH key or a compromised machine.
- Signatures. SSH host keys, commit signatures and SSH user keys stay classical (Ed25519, RSA, ECDSA). That is a future forgery risk, not a harvest-now one; it waits for GitHub and OpenSSH to ship post-quantum signatures.
- Traffic already recorded over classical connections.
