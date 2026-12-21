# Rig test: the CW ID timer (decision 92)

What it checks: with the CW ID timer (#382), the gaps between CW IDs on a
busy channel stay within the interval, and no ID cuts a call or its hang
time. The automated tests prove the decisions against the simulator; this
checks what the rigs actually transmit.

**Derek's go is given** (2026-12-21, ~05:30 CST, on #382). The check runs
after the timer's PR merges and the rigs update. Frequencies, power and
callsign stay as they are; only *when* the CW ID is sent changes.

## Test beds

| Rig | Mode | Frequency |
|---|---|---|
| rig-pi5 | DMR | 438.650 MHz |
| rig-zero | YSF | 438.750 MHz |

Both with `[station.cw_id] enabled = true`, `interval_min = 10`, the
embedded broker and a serial modem.

## Steps

1. Update both rigs to the image with the timer; confirm the log shows
   `cw_id: timer on`.
2. Link each to a busy talkgroup or reflector, so calls follow each other
   with short gaps.
3. Record RFWatch's decoded CW ID times on both channels over a few hours
   with traffic, and the calls' start and end times.
4. From the container log, note each `cw_id: no CW ID for ...` line (an ID
   the timer asked for) and any `cw_id: the CW ID did not go out` warning.

## Pass

- Every gap between CW IDs is at most 10 min plus one call's length.
- No CW ID starts during a call or within its hang time (10 s after an RF
  call, 3 s after a network call), and no call is cut short.

## Results

Posted on #382: rigs, image version, hours recorded, the longest gap per
channel and any ID that cut a call. Then #7's CW ID row is re-checked.
