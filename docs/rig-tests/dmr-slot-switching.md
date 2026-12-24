# Rig test: *Radio and web* talkgroup switching on a DMR slot (decision 107)

What it checks: setting a slot to *Radio and web* (#510) writes the preset `TGDynRewrite` rule, keeps the slot's pass-all, and on air the slot carries the web-selected talkgroup on TG 9, the radio's own talkgroups and the parrot. It also checks the downlink change this option brings: once a talkgroup is the slot's selection (set on the Networks page, or by keying it on the radio), its calls from BrandMeister go out on RF **as TG 9**, not under their own number. The automated tests prove the config and the rendered `DMRGateway.ini` against the simulator; this checks what the rig carries.

**This changes what the rig transmits. The PR merges only after Derek's go, and the steps below run only with his go for rig-pi5** (fs-hwtest card). Frequency, power, colour code, callsign and IDs stay as they are; only the routing of slot 2 changes.

## Who does what

- **fs-hwtest** (agent): steps 1, 2, 4 to 6, the log and Last Heard evidence for every on-air step, and the rollback. Agents never key a radio.
- **Derek at the radio:** every step that keys a radio: 3, 7 to 13 and the slot 1 checks (0 and 14). fs-hwtest blocks its card with the exact list, and records the evidence as Derek works through it.

## Evidence for each on-air step

- **What the hotspot transmits (downlink):** the MMDVM-Host log line for the call, with its slot and talkgroup, e.g. `DMR Slot 2, received network voice header from <call> to TG 9`. Copy the line with its timestamp.
- **What reaches the network (uplink):** BrandMeister Last Heard (or the device's page) for the call: talkgroup, slot and time. Where the step says *no network*, record that Last Heard has no entry, and the MMDVM-Host `received RF voice header` line showing the call did reach the hotspot.

## Test bed

| Rig | Mode | Frequency | Slot under test |
|---|---|---|---|
| rig-pi5 | DMR, duplex, BrandMeister | 438.650 MHz | slot 2 (slot 1 has a hand-written rule from 2026-12-21: *Custom rule* unless it is exactly the preset) |

A radio on the rig's colour code with, on slot 2: TG 9, TG 91 (or another quiet talkgroup the operator uses), TG 3100 on a channel whose RX group list holds **only** TG 3100, the slot 2 static (TG 313136 on 2026-12-21; read the current one from BrandMeister in step 2), and private-call contacts 9990 (parrot) and 4000. On slot 1: the parrot 9990 and the slot 1 static (TG 312752 on 2026-12-21).

## Before

0. **Slot 1 before:** a private call to 9990 on slot 1 echoes, and a call on the slot 1 static is heard on slot 1 under its own number. Record both MMDVM-Host lines (slot 1, talkgroup).
1. Save the current config (`GET /api/v1/config`, or copy `/config/ferrospot.toml`) and the rendered `DMRGateway.ini`.
2. From the config saved in step 1 only (no change): check the BrandMeister network has `pass_all_tg` and `pass_all_pc` holding 2, and no `tg_dyn_rewrite` rule on slot 2. On the Networks page, slot 2 reads *Talkgroups: key up from your radio*. **Other DMR networks:** record every other *enabled* DMR network in the saved config and whether it routes slot 2 (`pass_all_tg` or `pass_all_pc` holding 2, or a `tg_rewrite`, `pc_rewrite` or `tg_dyn_rewrite` rule on slot 2). DMRGateway tries every enabled network's rewrite rules before any pass-all, so the preset (a rewrite covering 1 to 9999999) takes that slot's calls away from such a network (decision 107). The 2026-12-21 baseline lists BrandMeister only. If another network does route slot 2, stop and add a step for it before going on: which of its calls now go to BrandMeister.
3. **Parrot:** a private call to 9990 on slot 2 echoes a few seconds later.

## Change

4. Settings → Network logins → BM: slot 1 shows *Custom rule* (read-only) or *Radio and web* (if its rule is exactly the preset), slot 2 *Radio only*. Pick *Radio and web* on slot 2. The review says *BM: Slot 2 talkgroups · Radio only → Radio and web* and that DMRGateway restarts. Apply (it waits for a gap in traffic).
5. The BM section of the new `DMRGateway.ini` has `TGDynRewrite=2,1,4000,5000,9,9999999,9990,4000` and still `PassAllTG=2` and `PassAllPC=2`; nothing else changed (diff against step 1).
6. `GET /api/v1/links`: slot 2 is `how: live`, `reason.talkgroup` 9.

## On air

7. **Parrot:** a private call to 9990 on slot 2 still echoes (the rule excludes 9990, so `PassAllPC` sends it to BrandMeister). Evidence: MMDVM-Host shows the echo on slot 2 as a private call from 9990.
8. **Web selection:** on the Networks page set slot 2 to TG 91. Key TG 9 on the radio: Last Heard shows the call on TG 91. TG 91 traffic is transmitted on slot 2 **as TG 9** (MMDVM-Host: slot 2, TG 9).
9. **Radio pick:** key TG 3100 on the TG 3100-only channel. Uplink: Last Heard shows it on TG 3100. DMRGateway makes TG 3100 the slot's selection at the end of that over (`RewriteDynTGRF.cpp` l.127-131); the Networks page still shows the one FerroSpot set, as documented. **Downlink, from then on:** TG 3100's traffic is transmitted on slot 2 **as TG 9** (MMDVM-Host: slot 2, TG 9, never TG 3100), so the TG 3100-only channel stays silent and a TG 9 channel hears it (`RewriteDynTGNet.cpp` l.41-62, registered ahead of the pass-all). Ask a second station to reply on TG 3100, or wait for traffic on it.
10. **Not the selection:** with TG 3100 still selected, a call on the slot 2 static arrives on slot 2 **under its own number** (MMDVM-Host: slot 2, TG 313136 or the current static), not as TG 9: the pass-all still carries every talkgroup that isn't the selection.
11. **Disconnect:** a private call to 4000 with a selection active clears it (DMRGateway sends it on as a group call to 4000); note what BrandMeister shows. With nothing selected, 4000 goes nowhere (decision 107): note whether a dynamic talkgroup stays linked on BrandMeister.
12. **TG 9 with nothing selected:** after step 11, key TG 9: the call goes to no network (no Last Heard entry).
13. **Private call to a user:** if a second operator agrees, a private call to their 7-digit DMR ID on slot 2. DMRGateway turns it into a group call to that number (decision 107): note what BrandMeister does with it.
14. **Slot 1 after:** repeat step 0. Same results, same MMDVM-Host lines (slot 1, same talkgroups).

## Pass

- Steps 5 to 10 and 14 behave as written: the parrot echoes before and after; the web-selected and the radio-picked talkgroup both come back on slot 2 as TG 9; a talkgroup that isn't the selection keeps its own number; slot 1 behaves as in step 0 and its rule is byte for byte the same.
- Step 2 found no other enabled network routing slot 2, or its extra step was added and passed.
- Steps 11 to 13 are observations for #607, not failures, unless the rig transmits something it didn't before on slot 1 or outside slot 2.
- Every on-air step has its evidence recorded (MMDVM-Host line, Last Heard entry or its absence).

## Rollback

Settings → Network logins → BM → slot 2 *Radio only*, apply: this removes only the preset rule and leaves `pass_all_tg` as it is. If the web UI isn't reachable, restore the config saved in step 1 (only the `tg_dyn_rewrite` line differs) and restart DMRGateway. Then repeat step 3, and check the TG 3100-only channel hears TG 3100 under its own number again.
