# Quick start: M17 on the M17 Project SX1255 shield

> Status: the shield is **tested for receive** on a Pi 4, a CM4 and a Pi
> Zero 2 W (2026-12-19, #270, rev A shields, m17-gateway outside FerroSpot).
> **TX is untested** (#278). This guide hasn't been run end to end on a test
> bed yet (NFR-10); it follows [host preparation](host-prep.md#m17-project-sx1255-shield)
> and the [MMDVM quick start](quick-start.md).

The SX1255 shield is a 400–510 MHz transceiver on the Pi's SPI and I2S pins.
FerroSpot runs it with m17-gateway, so it does **M17 only**: no DMR, YSF or
D-Star on this radio (decision 51). This guide takes it from a blank SD card
to a first receive check. Where a step is the same as in the
[MMDVM quick start](quick-start.md), it links there.

> **Don't transmit yet.** Transmitting on this radio hasn't been tested
> (#278: decode quality and TX test plan). FerroSpot can't switch
> m17-gateway's transmitter off (#279), so this guide leaves it nothing to
> send: no reflector, no link announcements, `duplex = false` (a duplex
> hotspot repeats every call it hears), no calls to `ECHO` or `INFO`.
> Step 6 lists them. Wait for #278 before you change that.

## 1. What you need

| Item | Tested | Notes |
|---|---|---|
| Raspberry Pi 4 | receive (rev A shield) | The shield is ALSA card 1, behind the headphone jack |
| Raspberry Pi CM4 | receive (rev A shield) | Card 0 |
| Raspberry Pi Zero 2 W | receive (rev A shield) | Card 0. About 21 % of one core while receiving |
| Raspberry Pi 3 | **untested** | Upstream lists it as supported |
| Raspberry Pi 5 | **untested** | Upstream hasn't tested it either |
| SX1255 shield rev B | **untested** | Its ID EEPROM can load the overlay itself ([host prep](host-prep.md#m17-project-sx1255-shield), step 1) |

You also need:

- A 70 cm antenna on the shield. Never run it without one.
- An M17 radio, to check that the hotspot hears you.
- A microSD card, Wi-Fi or Ethernet, and a licence that allows unattended
  operation where you are ([MMDVM quick start](quick-start.md), step 1).

## 2. Flash Raspberry Pi OS

As in the [MMDVM quick start, step 2](quick-start.md#2-flash-raspberry-pi-os):
Raspberry Pi OS Lite (trixie), 64-bit, with SSH on. Fit the shield before
the first boot, then log in with `ssh <your admin user>@hotspot.local`.
Skip the MMDVM guide's step 3: this radio doesn't use the serial port.

## 3. Prepare the host

All of this is in [host preparation](host-prep.md#m17-project-sx1255-shield),
with the reasons and what to do when a check fails. In short, in your
administrator login:

1. **Rev A or rev B?**
   ```sh
   cat /proc/device-tree/hat/product; echo
   ```
   `SX1255 HAT rev B`: the shield's EEPROM loads the overlay. Skip to item 3
   and leave out the `dtoverlay=sx1255-hat` and `gpio=` lines.
   `No such file or directory`: build and add the overlay (items 2 and 3).
2. **Build the overlay** from the pinned upstream source:
   ```sh
   sudo apt install -y device-tree-compiler
   curl -fsSLO https://raw.githubusercontent.com/M17-Project/SX1255_HAT-hw/b6d1242f0f9aaac7383565cf54f018abc73513d8/sw/overlay/sx1255-hat.dts
   echo 'ba2acc1b4dcc509204943f5a5d8f48a967dd974a4ca6a25246ce54366fb6701e  sx1255-hat.dts' | sha256sum -c -
   # sx1255-hat.dts: OK
   dtc -@ -I dts -O dtb -o sx1255-hat.dtbo sx1255-hat.dts
   sudo install -m 0644 sx1255-hat.dtbo /boot/firmware/overlays/
   ```
   Stop if `sha256sum` says `FAILED`.
3. **`config.txt`:** HDMI audio off, then (rev A only) the overlay and the
   shield's GPIO lines:
   ```sh
   sudo sed -i 's/^dtoverlay=vc4-kms-v3d$/dtoverlay=vc4-kms-v3d,noaudio/' /boot/firmware/config.txt
   printf 'dtoverlay=sx1255-hat\ngpio=22-25=ip,pd\n' | sudo tee -a /boot/firmware/config.txt
   ```
4. **Podman and the account.** The account gets the shield's groups, not
   `dialout`:
   ```sh
   sudo apt update && sudo apt install -y podman
   sudo useradd --create-home --groups spi,gpio,audio --shell /bin/bash ferrospot
   sudo loginctl enable-linger ferrospot
   ```
   The optional steps 3.4 (HTTPS on 443) and 3.5 (logs across reboots) of
   the [MMDVM quick start](quick-start.md#34-optional-https-on-port-443)
   apply here too, and so does Wi-Fi power save off (its step 3.1).
5. **Reboot and check:**
   ```sh
   sudo reboot
   ```
   ```sh
   ls -l /dev/spidev*             # only /dev/spidev0.0, group spi
   grep SX1255 /proc/asound/cards # one line: card 1 on a Pi 4, card 0 on a CM4 or Zero 2 W
   id ferrospot                   # groups: ferrospot, spi, gpio, audio
   ```
   Optional, the chip itself (version register `0x07`; the second number
   must be `11`):
   ```sh
   sudo apt install -y spi-tools
   printf '\007\000' | sudo spi-pipe -d /dev/spidev0.0 -s 500000 -b 2 -n 1 | od -An -tx1
   ```
   Anything else: [host prep](host-prep.md#m17-project-sx1255-shield),
   steps 4 and 5.

## 4. Install FerroSpot

Follow the [MMDVM quick start, step 4](quick-start.md#4-install-ferrospot),
with two differences.

**The config** (step 4.1) starts from the SX1255 example instead:

```sh
curl -fsSL -o config/ferrospot.toml \
  https://raw.githubusercontent.com/gx1400/FerroSpot/main/examples/sx1255.toml
```

Edit it to this (receive only, see step 6):

```toml
[station]
callsign = "N0CALL"
dmr_id = 1234567            # required by the config format; M17 doesn't use it
duplex = false              # simplex; a duplex hotspot repeats every call it hears

[modem]
kind = "sx1255"
dac_gain_db = -9            # the lowest transmit level, for when TX is tested
mixer_gain_db = -37.5

[rf]
rx_frequency_hz = 433475000 # simplex: the same frequency twice
tx_frequency_hz = 433475000
region = "itu2"             # "itu1" Europe/Africa, "itu2" the Americas, "itu3" Asia-Pacific

[m17]
enabled = true
announce_links = false      # no spoken link announcements on the air
# No reflector yet: RF only (step 6).
```

- **Radio kind:** `kind = "sx1255"` turns MMDVM-Host off and runs
  m17-gateway. Leave `[dmr]` and `[ysf]` out, or set `enabled = false`:
  FerroSpot refuses either one on this radio.
- **Frequency:** both frequencies must be 400–510 MHz (the chip's range),
  and with `region` set FerroSpot also refuses anything outside your
  region's amateur bands. Inside that, pick a simplex frequency that your
  national band plan allows for digital voice or hotspots, and stay out of
  the satellite segment, 435–438 MHz. #270 used 433.475 MHz. If you have no
  DMR ID, any number from 1 to 16777215 works for `dmr_id`.
- **Callsign:** m17-gateway uses `[station] callsign`. To send a suffix
  such as `N0CALL H`, set `callsign` under `[m17]`.

**The drop-in** (step 4.2) also passes the shield's devices. Add this second
drop-in next to `10-local.conf`:

```sh
cat > ~/.config/containers/systemd/ferrospot.container.d/20-sx1255.conf <<'CONF'
[Container]
AddDevice=/dev/spidev0.0:/dev/spidev0.0
AddDevice=/dev/gpiochip0:/dev/gpiochip0
AddDevice=/dev/snd:/dev/snd
CONF
```

Optional, not yet tried on a Pi: a `Volume=/proc/device-tree:/run/device-tree:ro`
line in that drop-in lets FerroSpot read the shield's ID EEPROM, so the Radio
card can name the board. What it exposes and how to back it out:
[host-prep](host-prep.md#m17-project-sx1255-shield), step 6.

Then start FerroSpot (step 4.4) and create the admin account
([step 5](quick-start.md#5-first-start-and-login)).

## 5. First receive check

1. **The radio opened.** In your administrator login:
   ```sh
   sudo -iu ferrospot podman logs ferrospot 2>&1 | grep -E 'SX1255|m17-gateway'
   ```
   Good: `Connected to SX1255 modem on /dev/spidev0.0` and
   `SX1255 modem initialized: RX=433475000 Hz, TX=433475000 Hz, ...` with
   your frequencies, and `No reflector configured: RF only`.
2. **The dashboard:** the Services card shows `m17-gateway` running.
3. **Your radio:** key up on the hotspot's frequency. Calls heard on RF show
   on the dashboard once the M17 activity feed (#275) is in the image; until
   then, the log lines above are the check. Use a plain call to your own
   callsign or `ALL`, not `ECHO` or `INFO`: both answer on the air.

If the log says something else:

| Log line | What to do |
|---|---|
| `m17-gateway: cannot use /dev/spidev0.0` (or `/dev/gpiochip0`), or `no /dev/snd` | The device or the account's group is missing: `ls -l` it, `id ferrospot`, and check `20-sx1255.conf`; then `daemon-reload` and restart |
| `SX1255 unexpected chip version: 0x00` (or `0xFF`) | The chip doesn't answer: power off, reseat the shield, check the `gpio=22-25=ip,pd` line ([host prep](host-prep.md#m17-project-sx1255-shield), step 5) |
| A config error on `rf.rx_frequency_hz` or `dmr.enabled` | A frequency outside 400–510 MHz or your region's bands, or DMR/YSF still on (step 4) |
| No m17-gateway lines at all | `[m17] enabled = true` and `[modem] kind = "sx1255"` are both needed |

## 6. Before you transmit

Wait for #278 (decode quality and TX test plan) to report. m17-gateway
transmits when it has something to send, and FerroSpot has no switch to
stop it yet (#279). These settings send it something, so leave them as in
step 4 until then:

- a `reflector` (the reflector's traffic goes out on the air);
- `duplex = true` (repeats every call it hears, with or without a
  reflector; keep `duplex = false` and the same frequency twice);
- `announce_links = true`, the default (spoken link changes);
- a call to `ECHO` (plays your call back) or `INFO` (speaks the link
  status).

After #278, link to a reflector by name from `M17Hosts.txt`, the list the
hotspot keeps up to date (`M17-M17`, `M17-XOR`, ...), and one module letter.
To list the names:

```sh
sudo -iu ferrospot podman exec ferrospot awk '!/^#/ {print $1}' /data/hostfiles/M17Hosts.txt
```

```toml
[m17]
enabled = true
reflector = "M17-M17"
module = "C"
```

### Testing with echo

Once transmitting is cleared (above), echo checks the radio, the frequency
and the hotspot in both directions without a reflector:

1. On the radio, set the destination to **`ECHO`**: the four letters, no
   module. On OpenRTX, set the destination to `ECHO` or `/ECHO` (the
   screen shows `M17 #ECHO`), then press the green button.
2. Key up, talk for a few seconds, release. The hotspot records the call
   and plays it back on its transmit frequency. Nothing of it goes to the
   reflector.
3. Set the destination back (usually `ALL`), or every call keeps
   coming back instead of reaching the reflector.

`INFO` works the same way and speaks the link status. The hotspot answers
these addresses:

| On the radio | Why |
|---|---|
| `ECHO`, `INFO` | The plain form, and what OpenRTX sends for a screen showing `M17 #ECHO` (its `#` is only a display prefix). The M17 specification listed it for echo and info from 2022 until September 2024 |
| `/ECHO`, `/INFO` | m17-gateway's own names (OpenRTX shows `M17 #/ECHO`) |
| `#ECHO`, `#INFO` | Also accepted, as m17-gateway encodes them, for clients that can send a real `#`. Prefer the plain form: it works the same on every radio |

Anything else, `ECHO A` or `PARROT` for example, is an ordinary destination
and goes to the reflector. If nothing comes back, m17-gateway's debug log
says why: `receivedRFLSF() Echo` (the hotspot took it as echo, so check the
transmit side) or `receivedRFLSF() RFStream: <destination>` (it heard you,
but that destination is no command).

## 7. Updates and more

Updates, backups and going back to an older image work as for the MMDVM
hats ([step 8](quick-start.md#8-updates-backups-and-going-back)). The
overlay and the `config.txt` lines stay on the SD card; an image update
doesn't touch them. Every setting of this radio: README, *Configuration*
(`modem.kind = "sx1255"` and `m17.*`).
