# m17-gateway's Go modules

`go.mod` and `go.sum` here replace those of the pinned `upstream/m17`
submodule (jancona/m17) when the image builds m17-gateway (see the
Dockerfile's `go` and `g4klx-source` stages). They are upstream's files with
security fixes in its dependencies that upstream has not taken yet:

| Module | Upstream | Here | Why |
| --- | --- | --- | --- |
| `golang.org/x/net` | v0.60.0 | v0.64.0 | GO-2026-7051 (High), fixed in v0.64.0; flagged by the image's Grype scan (#398) |

`go get` pulled `golang.org/x/sys`, `x/crypto`, `x/sync` and `x/text` up to
the versions x/net v0.64.0 needs. Every hash in `go.sum` was checked against
sum.golang.org when the files were made.

**Regenerate** whenever the submodule moves (the build reads only these
files, so an upstream go.mod change is otherwise ignored), and drop a row once
upstream requires the fixed version:

```sh
cp upstream/m17/go.mod upstream/m17/go.sum container/m17/
podman run --rm -v "$PWD/container/m17:/m17:Z" -w /m17 \
  docker.io/library/golang:<the Dockerfile's go stage tag@digest> \
  env GOTOOLCHAIN=local go get golang.org/x/net@v0.64.0
```

Both files are inputs of the G4KLX artifact's tag hash
(`scripts/g4klx-pin.sh`), so a change here rebuilds the artifact.

## Source patches

`patches/*.patch` are applied to the submodule's source in name order when
the image builds m17-gateway (the Dockerfile's `g4klx-source` stage,
`patch -p1 --fuzz=0`). The submodule itself stays at upstream's commit. The
build then runs the patches' own Go tests, so a patch that no longer applies
or no longer works fails the build. They are inputs of the artifact's tag
hash too. The image ships them in `/usr/share/doc/m17-gateway/patches/`
next to upstream's `LICENSE`, as the notice that the binary is built from
changed source (Apache-2.0 §4(b)). Why FerroSpot patches m17-gateway at all,
and which echo and info addresses it answers: decision 117 in
[`docs/decisions.md`](../../docs/decisions.md).

| Patch | What | Why | Upstream |
| --- | --- | --- | --- |
| `0001-gateway-echo-info-addresses.patch` | `ECHO` and `INFO` as plain base-40 text (`0x0000000ED87D` and `0x0000000ECDB9`; listed in the M17 specification from 2022 until September 2024, reserved by none of its current text; what an OpenRTX radio sends when set to `ECHO`, which its screen shows as `M17 #ECHO`) are gateway commands next to `/ECHO`, `#ECHO`, `/INFO`, `#INFO`. So are `0x00000251D388` and `0x0000025024E8`, the text after one leading space: no radio is known to send them (OpenRTX's `#` is only its display prefix), but no callsign starts with a space, so answering them is harmless. An echo recorded without a last frame is played back with one | #697: upstream answers only its own `/` and `#` names, and a call to any other form went to the reflector as an ordinary destination | Not offered yet. Upstream's `docs/m17-gateway-commands.md` says plain `ECHO` and `INFO` are deliberately not commands, so this needs a conversation with its maintainer; the patch has no docs change for upstream |

**Keep them few.** A patch is for a fix FerroSpot needs before upstream has
it. Offer it upstream (drafted for the maintainer to file, like the other
upstream asks in decision 51), and drop the patch when the pinned commit
contains it.

**When the submodule moves**, each patch must still apply with no fuzz. To
refresh or write one, work in a scratch clone at the pinned commit:

```sh
git clone upstream/m17 /tmp/m17 && cd /tmp/m17
patch -p1 --fuzz=0 < "$OLDPWD/container/m17/patches/0001-gateway-echo-info-addresses.patch"
# edit, then test in the Dockerfile's go image:
podman run --rm -v "$PWD:/m17:Z" -w /m17 \
  docker.io/library/golang:<the Dockerfile's go stage tag@digest> \
  go test ./cmd/m17-gateway/
git add -N . && git diff > "$OLDPWD/container/m17/patches/<name>.patch"
```

Keep the description lines at the top of the patch file (`patch` skips
them).
