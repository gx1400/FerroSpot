# Quick start: a Raspberry Pi hotspot with an MMDVM hat

> Last verified against: `0c49837` (`main`, 2026-12-19), Raspberry Pi 5 +
> MMDVM_HS_Dual_Hat and Pi Zero 2 W + MMDVM_HS_Hat.

From a blank SD card to a first call on the air, for someone who has never
used FerroSpot. Every command can be copied as it stands; replace the
placeholders (`N0CALL`, `1234567`, `10.0.0.50`, `hotspot.local`, `admin`)
with your own values. Anything not tried on the test beds is marked
**untested** (NFR-10). The details behind each step are in
[host preparation](host-prep.md), the [README](../README.md) and
[`examples/ferrospot.toml`](../examples/ferrospot.toml).

> FerroSpot is pre-alpha and AI-generated (see the [README](../README.md)).
> Keep the hotspot on a network you trust and never expose it to the
> internet.

## 1. What you need

| Item | Tested | Notes |
|---|---|---|
| Raspberry Pi 5 | yes (4 GB) | 64-bit Raspberry Pi OS |
| Raspberry Pi Zero 2 W | yes | The floor board (NFR-1). The test bed runs 64-bit Raspberry Pi OS Lite and the arm64 image; 32-bit and the armv7 image are **untested** on a board |
| Raspberry Pi 4 + USB MMDVM_HS_Hat | yes (4 GB, DMR and YSF) | [Host prep](host-prep.md), USB section |
| Raspberry Pi 3/4 + GPIO hat | UART verified, **not on air** (NFR-10) | The modem answers on `/dev/ttyAMA0`; [host prep](host-prep.md), Pi 3/4 section |
| Raspberry Pi 3 | **untested** | Same steps as the Pi 4 |
| MMDVM_HS_Hat (simplex) | yes (v1.6.1, on the Zero) | `/dev/ttyAMA0` at 115200 baud, TCXO 14.7456 MHz |
| MMDVM_HS_Dual_Hat (duplex) | yes (v1.6.1, on the Pi 5) | `/dev/ttyAMA0` at 115200 baud, TCXO 14.7456 MHz |
| Other MMDVM_HS-class GPIO hats | **untested** | Should work the same on `/dev/ttyAMA0` |
| USB modems | yes (MMDVM_HS_Hat behind a CH340, on the Pi 4) | Other bridges untested; after replugging, restart the container (#232) |
| M17 Project SX1255 shield | receive only | M17 only; TX untested. Its own guide: [SX1255 quick start](quick-start-sx1255.md) |

You also need:

- An antenna for the hat's band (70 cm on both test beds). Never transmit
  without one.
- A microSD card (the test beds use 16 GB) and a computer with
  [Raspberry Pi Imager](https://www.raspberrypi.com/software/).
- Wi-Fi or Ethernet with internet access.
- An amateur radio licence that allows unattended or remote digital
  operation where you are. Check your own country's rules.
- For DMR: a DMR ID from [RadioID.net](https://radioid.net/), and on
  [BrandMeister](https://brandmeister.network/) SelfCare a hotspot
  password for it. Optionally an ESSID: your 7-digit DMR ID plus two digits
  from 01 to 99 (`123456701`), so one ID can run several hotspots. Only the
  two digits go on the network (`essid = 1`); the 7 digits stay in `dmr_id`.
- For YSF (System Fusion): the reflector you want to link to, named as
  YSFGateway names it, `<country>-<name>` (for example `US-KCWide`), or an
  FCS room (`FCS00290`).
- Optional: a 128x64 I2C OLED (0.96" SSD1306 or 1.3" SH1106) or a Nextion
  screen ([Nextion displays](nextion.md)).

## 2. Flash Raspberry Pi OS

1. In Raspberry Pi Imager choose your board, then **Raspberry Pi OS Lite**
   (trixie, Debian 13): **64-bit** for a Pi 5 or a Zero 2 W (both tested),
   Pi 4 or Pi 3 (**untested**). The Zero 2 W test bed runs the 64-bit Lite
   (`aarch64`, the arm64 image) within the memory budgets; the 32-bit Lite
   and the armv7 image are **untested** on a board.
2. In the customisation settings set:
   - **Hostname**, for example `hotspot` (the Pi is then `hotspot.local`).
   - **User name and password** for your administrator account. Don't call
     it `ferrospot`: that name is the unprivileged account FerroSpot runs as
     (step 3.3).
   - **Wi-Fi** network, password and country (unless you use Ethernet).
   - **Locale**: time zone and keyboard layout.
   - **SSH** on, with public-key authentication and your public key.
3. Write the card, put it in the Pi with the hat fitted, power it up and
   log in from your computer:
   ```sh
   ssh <your admin user>@hotspot.local
   ```

All commands in step 3 run in this administrator login.

## 3. Prepare the host

Condensed from [host preparation](host-prep.md); read it for the reasons.

### 3.1 Serial port, I2C and Wi-Fi

Give the hat the Pi's UART. Each `tee -a` appends to the end of
`/boot/firmware/config.txt`, which on Raspberry Pi OS is the `[all]`
section.

Raspberry Pi 5 (Bluetooth doesn't share this UART):

```sh
echo 'dtparam=uart0=on' | sudo tee -a /boot/firmware/config.txt
```

Pi Zero 2 W (and, **untested**, Pi 3 and Pi 4), where Bluetooth must give the
UART up:

```sh
printf 'dtoverlay=disable-bt\ndtparam=uart0=on\n' | sudo tee -a /boot/firmware/config.txt
```

These are the Zero 2 W test bed's lines. Raspberry Pi's documentation asks
only for `disable-bt` on these boards; the test bed hasn't been tried
without `dtparam=uart0=on` ([host prep](host-prep.md), Pi 3/4 step 1).

Turn the serial login console off. On the Zero 2 W, Pi 3 and Pi 4 it would
talk over the hat's UART; on the Pi 5 it uses a separate debug UART, so
this step is optional there. The first command prints nothing when the
console is already off:

```sh
grep -o 'console=serial0,[0-9]*' /boot/firmware/cmdline.txt
sudo sed -i 's/console=serial0,[0-9]* //' /boot/firmware/cmdline.txt
```

Only with an OLED display, turn on the I2C bus:

```sh
echo 'dtparam=i2c_arm=on' | sudo tee -a /boot/firmware/config.txt
```

On Wi-Fi, turn power save off. On the Zero 2 W test bed this cut the slowest
of 60 dashboard requests from 1042 ms to 125 ms (#196):

```sh
printf '[connection]\nwifi.powersave = 2\n' |
  sudo tee /etc/NetworkManager/conf.d/90-wifi-powersave-off.conf
```

### 3.2 Podman

```sh
sudo apt update
sudo apt install -y podman
podman --version    # 5.4 or later; the test beds run 5.4.2
```

### 3.3 The `ferrospot` account

FerroSpot runs rootless as a dedicated account whose only extra group is
`dialout` (plus `i2c` for an OLED). Never add `sudo`, `adm`, `docker` or
`gpio`: the container gets every group of this account
([host prep](host-prep.md), steps 4 and 6). The test beds call it `ferro`;
this guide uses `ferrospot`, as host prep does.

```sh
sudo useradd --create-home --groups dialout --shell /bin/bash ferrospot
sudo loginctl enable-linger ferrospot    # FerroSpot starts at boot without a login
```

Only with an OLED display:

```sh
sudo usermod -aG i2c ferrospot
```

### 3.4 Optional: HTTPS on port 443

A rootless container can't use ports below 1024. To serve HTTPS on 443
instead of the default 8443, allow ports from 443 up (both test beds have
this; HTTPS on 443 itself is **untested**). Skip this step to keep HTTPS on
8443, or on any port of 1024 or above, which needs nothing on the host
([host prep](host-prep.md), step 11):

```sh
echo 'net.ipv4.ip_unprivileged_port_start = 443' |
  sudo tee /etc/sysctl.d/99-ferrospot-https.conf
```

Then set `port = 443` under `[web.tls]` (README, *HTTPS*).

### 3.5 Optional: keep logs across reboots

Raspberry Pi OS keeps the systemd journal, where FerroSpot's log ends up, in
RAM, so a reboot loses it. Both test beds keep it on the SD card, capped at
50 MB and 30 days (the logs hold callsigns and IP addresses; why these
limits: [host prep](host-prep.md), step 12):

```sh
sudo mkdir -p /etc/systemd/journald.conf.d
sudo tee /etc/systemd/journald.conf.d/50-ferrospot-persistent.conf <<'CONF'
[Journal]
Storage=persistent
SystemMaxUse=50M
SystemMaxFileSize=10M
SystemKeepFree=1G
MaxFileSec=1week
MaxRetentionSec=30day
RuntimeMaxUse=16M
CONF
```

The reboot in the next step applies it.

### 3.6 Reboot and check

```sh
sudo reboot
```

Log in again, then:

```sh
ls -l /dev/ttyAMA0          # crw-rw---- 1 root dialout ...
ls -l /dev/serial0          # Zero 2 W, Pi 3, Pi 4: -> ttyAMA0 (on a Pi 5: -> ttyAMA10, that's fine)
id ferrospot                # groups: ferrospot, dialout (and i2c for an OLED), nothing else
iw dev wlan0 get power_save # Wi-Fi only: Power save: off
```

With an OLED, `sudo apt install -y i2c-tools` and then `sudo i2cdetect -y 1`
shows the display at `3c`.

## 4. Install FerroSpot

### 4.1 Directories and the first config

Open a shell as `ferrospot` (every command until `exit` runs as `ferrospot`):

```sh
sudo -iu ferrospot
```

```sh
mkdir -p ~/ferrospot && cd ~/ferrospot
mkdir -m 0700 config data backup
curl -fsSL -o config/ferrospot.toml \
  https://raw.githubusercontent.com/gx1400/FerroSpot/main/examples/ferrospot.toml
chmod 0600 config/ferrospot.toml
nano config/ferrospot.toml
```

Edit the example to match your station. A simplex hat with DMR on
BrandMeister and YSF looks like this (checked with the image's own config
validation):

```toml
[station]
callsign = "N0CALL"
dmr_id = 1234567            # your 7-digit DMR ID, never the 9-digit ESSID
duplex = false              # true for a duplex hat (MMDVM_HS_Dual_Hat)

[station.cw_id]
enabled = true              # Morse ID while idle; most licences require one
interval_min = 10

[modem]
kind = "serial"
port = "/dev/ttyAMA0"
speed = 115200

[rf]
rx_frequency_hz = 438800000 # simplex: the same frequency twice
tx_frequency_hz = 438800000
region = "itu2"             # "itu1" Europe/Africa, "itu2" the Americas, "itu3" Asia-Pacific

[dmr]
enabled = true
color_code = 1

[[dmr.networks]]
name = "BM"
address = "3102.master.brandmeister.network"  # your nearest BrandMeister master
password = "<hotspot password>"               # from BrandMeister SelfCare
essid = 1                                     # hotspot suffix 01-99: logs in as 123456701; leave out to log in with dmr_id
# api_key = "<BrandMeister API key>"          # optional, from SelfCare; only checked for now (decision 116)
pass_all_tg = [1, 2]
pass_all_pc = [1, 2]

[ysf]
enabled = true
startup = "US-KCWide"       # <country>-<name> from YSFHosts.json, or an FCS room "FCS00290"
```

- **Frequencies:** `tx_frequency_hz` is what the hotspot transmits (your
  radio's receive frequency), `rx_frequency_hz` what it listens on. Pick a
  frequency your national band plan allows for a hotspot. With `region` set,
  FerroSpot refuses frequencies outside the region's amateur bands.
- **Duplex:** set `duplex = true` and a pair, for example
  `tx_frequency_hz = 433650000`, `rx_frequency_hz = 438650000` and
  `offset = "standard"` (Region 2 70 cm: receive 5 MHz from transmit). This
  is the Pi 5 test bed's pair.
- **One mode only:** set `enabled = false` under `[dmr]` or `[ysf]`.
- **OLED:** add `[display]` with `type = "oled"` (README, *OLED display*).

Every setting and its limits: README, *Configuration*, and the JSON Schema
at `GET /api/v1/config/schema`.

Then hand the directories to the container's user. After this, edit the file
with `podman unshare nano ~/ferrospot/config/ferrospot.toml`:

```sh
podman unshare chown -R 1000:1000 config data backup
```

### 4.2 The quadlet and your drop-in

```sh
mkdir -p ~/.config/containers/systemd/ferrospot.container.d
curl -fsSL -o ~/.config/containers/systemd/ferrospot.container \
  https://raw.githubusercontent.com/gx1400/FerroSpot/main/deploy/ferrospot.container
```

Never edit `ferrospot.container` itself: put your settings in a drop-in, so
a newer copy can replace it unchanged. This one opens the web UI to the LAN.
`FSP_ALLOWED_HOSTS` lists every address and name you will type in the
browser (comma-separated, no port needed):

```sh
cat > ~/.config/containers/systemd/ferrospot.container.d/10-local.conf <<'EOF'
[Container]
Environment=FSP_LISTEN=0.0.0.0:8080
Environment=FSP_ALLOWED_HOSTS=10.0.0.50,hotspot.local
# Only until the admin account exists (step 5):
Environment=FSP_ALLOW_UNAUTHENTICATED_NETWORK=1
EOF
```

With an OLED, add `AddDevice=/dev/i2c-1:/dev/i2c-1` under `[Container]`.

To keep the UI on loopback instead, leave out the `FSP_*` lines and reach it
through an SSH tunnel:
`ssh -L 8080:127.0.0.1:8080 <your admin user>@hotspot.local`, then
`http://localhost:8080`.

### 4.3 Automatic updates every hour

`podman auto-update` pulls a newer image for containers marked
`AutoUpdate=registry`, as the shipped quadlet is, and restarts them; if
the new one doesn't turn healthy, it goes back to the old image (step 8).
Podman's timer runs it daily once you enable it (step 4.4); the test beds
run it hourly:

```sh
mkdir -p ~/.config/systemd/user/podman-auto-update.timer.d
printf '[Timer]\nOnCalendar=\nOnCalendar=*-*-* *:20:00\nRandomizedDelaySec=300\n' \
  > ~/.config/systemd/user/podman-auto-update.timer.d/hourly.conf
```

An update restarts the container, which cuts off a call on air. To have
each run wait for the call to end first (at most 10 minutes; if it goes on
longer, that run is skipped and the next one tries again), add FerroSpot's
pre-check to the auto-update service ([apply when
idle](architecture.md#apply-when-idle), #179):

```sh
mkdir -p ~/.config/systemd/user/podman-auto-update.service.d
curl -fsSL -o ~/.config/systemd/user/podman-auto-update.service.d/50-ferrospot-wait-idle.conf \
  https://raw.githubusercontent.com/gx1400/FerroSpot/main/deploy/podman-auto-update.service.d/50-ferrospot-wait-idle.conf
exit
```

Back in your administrator login,
`sudo journalctl _SYSTEMD_USER_UNIT=podman-auto-update.service` then shows
`a call is in progress on DMR; waiting for it to end` when a run waited.

### 4.4 Start

Back in your administrator login. The account has no password or SSH key,
so you manage its services from here with `--machine=ferrospot@.host`
(`systemctl --user` after `sudo -iu` fails: there is no user session bus):

```sh
sudo systemctl --machine=ferrospot@.host --user daemon-reload
sudo systemctl --machine=ferrospot@.host --user enable --now podman-auto-update.timer
sudo systemctl --machine=ferrospot@.host --user start ferrospot
sudo systemctl --machine=ferrospot@.host --user status ferrospot
sudo systemctl --machine=ferrospot@.host --user list-timers
```

The first start pulls the image: about 5 s on the Pi 5, 40 s on the Zero
2 W. `start` returns once the container is healthy: FerroSpot answers and,
with a serial modem configured, the modem is open (step 8).
`ferrospot` needs no `enable`; the quadlet starts it at every boot.
`list-timers` shows `podman-auto-update.timer` with its next run.

### 4.5 Optional: GPS from gpsd

If a GPS receiver is attached to this Pi or to another machine on your
network, FerroSpot can use it for the station position and to check the
clock (a Pi without a real-time clock starts with the wrong time). Set up
gpsd there first ([host prep, *GPS from gpsd*](host-prep.md#gps-from-gpsd-optional-any-board),
which also covers chrony). Then, after the first login (step 5), turn it on
in **Settings → GPS** and press **Test connection**, or add this to
`ferrospot.toml` and restart `ferrospot`:

```toml
[gps]
enabled = true
host = "192.168.1.20"   # the gpsd machine; 127.0.0.1 for gpsd on this Pi
```

System health then shows *GPS*, *GPS fix* and *Clock*. Visitors who aren't
signed in see the position only as its 6-character grid square
(`location_precision`, README *GPS (gpsd)*).

## 5. First start and login

There is no default password. FerroSpot prints a one-time setup code to the
container log:

```sh
sudo -iu ferrospot podman logs ferrospot 2>&1 | grep 'Setup code'
# ... WARN ferrospot::auth::code: Setup code: 7Q4K-M2XD (valid 30 minutes; ...)
```

1. Open `http://hotspot.local:8080` (or `http://10.0.0.50:8080`). Can't
   find it, or the page says FerroSpot doesn't answer to this address yet?
   See [5.1](#51-find-the-hotspot-on-your-network).
2. Enter the setup code, choose the admin user name and a password of at
   least 12 characters.
3. Sign in.

A code is valid for 30 minutes; a new one appears after that, after 5 wrong
tries and at every restart until the admin exists. Sessions last 12 hours
idle and 30 days at most; a restart signs everyone out.

From then on anyone on your network who opens the address sees the dashboard
**read-only** (last heard, network links, modes, health), with a *Sign in*
button at the top. Settings and every change need you to sign in; opening
*Settings* takes you to the sign-in page and back. If the hotspot is on a
network you don't trust, require a login for everything: *Settings →
Security*, untick *Show the dashboard without signing in*, *Save* (or
`anonymous_view = false` under `[auth]` in `ferrospot.toml`). It takes effect
at once.

**`FSP_ALLOW_UNAUTHENTICATED_NETWORK`** (decision 41) only lets FerroSpot
listen beyond loopback **before** the first admin account exists, so you can
do the setup above from another device. Before the admin exists, every API
route except the health check needs a login either way. Once the admin exists it isn't needed, and
the log says so:

```text
INFO ferrospot: FSP_ALLOW_UNAUTHENTICATED_NETWORK is no longer needed and can be removed: an admin account exists, so settings and every change need a login
```

Remove its line from the drop-in, then restart:

```sh
sudo -iu ferrospot nano .config/containers/systemd/ferrospot.container.d/10-local.conf
sudo systemctl --machine=ferrospot@.host --user daemon-reload
sudo systemctl --machine=ferrospot@.host --user restart ferrospot
```

Plain HTTP sends the password unencrypted. Beyond a trusted LAN turn on
HTTPS (README, *HTTPS*; `self_signed = true` needs no certificate of your
own).

### 5.1 Find the hotspot on your network

The dashboard is at `http://<name or address>:8080`. To find the Pi:

- **Its name.** The host name you set in Raspberry Pi Imager (step 2), with
  `.local` after it: `hotspot` is `hotspot.local`. On most computers and
  phones `ping hotspot.local` shows its address. If it says the name is
  unknown, your network or device doesn't support `.local` names (some
  routers, some Android phones, older Windows): use the address instead.
- **Its address.** Your router's web page lists the connected devices,
  often under *Clients*, *Attached devices* or *DHCP leases*. Look for the
  Pi's host name. If you are logged in to the Pi, `hostname -I` prints it.
- **A fixed address.** The router can hand the Pi the same address every
  time (often *Address reservation* or *Static lease*). Then a bookmark keeps
  working.
- **Not there at all?** A Zero 2 W takes a minute or two to start. A phone
  on a guest network often can't see other devices: use the main network.

**Allow the name or address you type.** FerroSpot only answers to the names
and addresses in `FSP_ALLOWED_HOSTS`. Any other one gets a page that says
*FerroSpot doesn't answer to this address yet*, with the name it got and the
line to add. Put every name and address you use in your drop-in, separated
by commas, without a port. Only add a name or address you use for this
hotspot yourself. If you got here from a link and don't recognise the name
the page shows, don't add it.

```sh
sudo -iu ferrospot nano .config/containers/systemd/ferrospot.container.d/10-local.conf
# Environment=FSP_ALLOWED_HOSTS=10.0.0.50,hotspot.local
sudo systemctl --machine=ferrospot@.host --user daemon-reload
sudo systemctl --machine=ferrospot@.host --user restart ferrospot
```

With compose it is `FSP_ALLOWED_HOSTS: 10.0.0.50,hotspot.local` under
`environment:`, then `podman compose up -d`. The check protects the
dashboard from DNS rebinding, a trick that lets a web page on another site
reach devices on your network, so never use `FSP_ALLOWED_HOSTS=*`: it turns
the check off. The page is in English only: it is shown before the web app,
and with it its translations, can load.

## 6. Commissioning checklist

What a working hotspot looks like on the dashboard
([UX](ux.md), *Dashboard*):

- [ ] **Radio card:** the modem is open (**TRX** *Listening*, not *Off
      air*); the board, firmware and TCXO come from the modem's firmware
      description (both test bed hats report a 14.7456 MHz TCXO).
- [ ] **Radio card:** RX and TX frequency as configured, *simplex* or
      *duplex* as your hat, the DMR ID with the network's ESSID, colour code,
      and the timeslots: *TS2* simplex, *TS1 + TS2* duplex.
- [ ] **Networks card:** *DMR BM* **Logged in**; *YSF* **Linked to** your
      reflector.
- [ ] **Services card:** every service running; YSFGateway may show
      *Waiting for network* for a moment after boot (troubleshooting below).
- [ ] **Configuration row:** no *Needs attention*. It warns, for example,
      while station identification is off or no `[rf] region` is set.
- [ ] **Caller names:** about a minute after the start the log shows
      `DMR ID database loaded ids=...` (RadioID.net's list, downloaded by the
      hotspot itself, then daily); until then DMR callers show as numbers.
- [ ] **DMR parrot:** on your radio, a **private call to 9990** on **TS2**,
      colour code as configured. Talk a few seconds, release, and the
      Parrot plays you back. Tested on the Pi 5: BER 0.2 %, 0 % packet loss.
      The call shows on the dashboard with RSSI and BER, and the Networks
      page says whether the BER is *Good* (below 1 %), *Usable* or *Poor*;
      for *Poor* it links to the radio's calibration.
- [ ] **YSF:** key up in DN mode; the dashboard shows your call and the
      reflector's traffic comes back over the air. A YSF parrot test is
      **untested** on the test beds.
- [ ] **Station identification:** with `[station.cw_id] enabled = true`
      the hotspot sends your callsign in Morse on its transmit frequency
      every `interval_min` minutes (10 by default), on a busy channel in the
      first gap between calls, again at the next gap if a call cut it
      short, and a minute after each start: you hear a short Morse burst
      on the radio. `[dmr.beacons]` adds DMR roaming
      beacons, off by default: `mode = "network"` sends one when the DMR
      network asks for it, `"timed"` every `interval_s` seconds.
- [ ] **Displays:** an OLED shows the callsign, IP address and temperature
      while idle and every call; if it stays dark, the container log says why
      (`OLED: cannot open /dev/i2c-1`). Nextion: [Nextion displays](nextion.md).
- [ ] **Reboot test:** `sudo reboot`; the dashboard comes back by itself.
      Measured from kernel start to modem open: 16.6 s on the Pi 5, 37 s on
      the Zero 2 W.

The container log:

```sh
sudo -iu ferrospot podman logs --since 10m ferrospot
```

## 7. Troubleshooting

These are the problems hit on the test beds, with their fixes.

**The browser shows *FerroSpot doesn't answer to this address yet* (403;
API clients get `unexpected Host header "<host>"; add it to
FSP_ALLOWED_HOSTS if this is intended`).** The address or name in the
browser's address bar isn't in `FSP_ALLOWED_HOSTS`. This applies to direct
access by IP address too. Add it in `10-local.conf`, `daemon-reload` and
restart ([5.1](#51-find-the-hotspot-on-your-network)). Never use
`FSP_ALLOWED_HOSTS=*`: it turns off the DNS-rebinding check.

**The service stops at once and the log says `refusing to listen on
0.0.0.0:8080: no admin account exists yet`.** A LAN listen before the first
admin needs `FSP_ALLOW_UNAUTHENTICATED_NETWORK=1` (step 5), or keep
`FSP_LISTEN` on loopback and use the SSH tunnel for the setup.

**The container crash-loops with `/data is missing or not writable by uid
1000`.** The `podman unshare chown` of step 4.1 is missing (#188). As
`ferrospot`: `cd ~/ferrospot && podman unshare chown -R 1000:1000 config data
backup`, then restart.

**The log says ``config is not valid TOML: line 35, column 10: unknown field
`bogus`, expected one of ...``.** Either a typo (the message lists the allowed names), or the config
uses a setting newer than the running image, for example after copying an
example from a newer `main` or after reverting to an older image. Update the
image (step 8) or remove the setting.

**The YSF gateway shows *Waiting for network* and the log `YSFGateway:
waiting for DNS: fcs999.xreflector.net`.** YSFGateway needs DNS when it
starts, so FerroSpot holds it until the name resolves and then starts it
on its own (#143, decision 31); DMR and the modem keep working. If it never
clears, check internet and DNS:
`sudo -iu ferrospot podman exec ferrospot getent ahosts fcs999.xreflector.net`.

**The modem doesn't answer (TRX *Off air*).** Check, in this order:

1. `ls -l /dev/ttyAMA0` exists and belongs to `dialout` (step 3.6). If it
   is missing, the `config.txt` lines of step 3.1 are missing or sit under a
   filter section such as `[cm4]` instead of `[all]`.
2. `id ferrospot` includes `dialout`, and `GroupAdd=keep-groups` is still in
   the quadlet.
3. The serial console is off (step 3.1) on a Zero 2 W, Pi 3 or Pi 4.
4. `[modem] port = "/dev/ttyAMA0"` and `speed = 115200` (both test bed
   hats). On a Pi 5 never use `/dev/serial0`: it is the debug UART there.

**Settings says a DMR network needs a password.** DMRGateway can't start a
network without one, and one such network used to stop every DMR network.
Enter the hotspot password (BrandMeister: *Hotspot Security* in SelfCare) in
Settings → Network logins, or switch that network off. Until then that network
stays off: after an image update or a restart the hotspot starts without it,
the other networks and YSF keep working, and the log says
`DMR network "<name>" has no password; rendered switched off until one is set`
(#457). Settings won't apply other changes until this one is fixed.

**DMR shows *Auth failed* or *Login failed*.** The hotspot password doesn't
match BrandMeister SelfCare, or the login (`essid`, or a whole `id`) isn't
the one SelfCare lists for this hotspot. Older images showed *linking* forever after a good login (#193);
update the image.

**DMR shows *No reply*: logged in, but nothing came back from the parrot.**
The login works (it goes out from the hotspot), but what BrandMeister sends
back doesn't reach it. This is the router or a firewall: the hotspot needs
UDP replies from the master (port 62031) let back in. Most home routers do this
by themselves; behind carrier-grade NAT, a strict or symmetric NAT, or a
firewall that drops unknown UDP (guest Wi-Fi, mobile hotspots, office
networks), they don't. Allow UDP from the master's port back to the hotspot,
or try another network such as a phone's hotspot to confirm. A quiet
talkgroup is normal: only the parrot call (private call 9990) expects an
answer.

**The dashboard is slow or freezes now and then on Wi-Fi.** Wi-Fi power save
is still on (step 3.1, #196). `sudo iw dev wlan0 set power_save off` turns it
off at once.

**The dashboard can't be reached from a VPN or another firewall zone, though
the Pi is up.** The hotspot listens on all addresses (`Network=host`), so
this is the firewall between the networks: it must allow the browser's
network to the hotspot's port 8080 (8443 for HTTPS) and the hotspot's
replies back. Zone-based firewalls often need the return direction allowed
too. Add the address you type to `FSP_ALLOWED_HOSTS` as well. The radio side
needs only outbound internet (BrandMeister on UDP 62031, YSF reflectors).

**Times are wrong right after a Zero 2 W boots.** The Zero has no real-time
clock: it starts with a stale time and steps to the right one at the first
NTP sync, once the network is up (about 30 s after boot). Call times before that
are off, and HTTPS may flag a certificate as not valid yet; both clear by
themselves. Boot to modem open takes about 37 s on the Zero.

**`start ferrospot` takes 5 minutes, then fails, and the container keeps
restarting.** The health check never passed (step 8). Usually the modem
doesn't open: a wrong `[modem] port`, the hat not seated, or the serial
console still on the UART (step 3.1). `sudo -iu ferrospot podman exec
ferrospot ferrospot --health-check` says what it sees, and the web UI
works for the 5 minutes of each try, so you can fix the port there.

**FerroSpot doesn't come back after a reboot.** `loginctl show-user ferrospot
-p Linger` must say `Linger=yes` (step 3.3). Compose's `restart:
unless-stopped` doesn't survive a reboot under rootless Podman; use the
quadlet.

**The container refuses to start after enabling `PodmanArgs=--memory=256m`.**
Raspberry Pi OS turns the memory cgroup off; add `cgroup_enable=memory` to
`/boot/firmware/cmdline.txt` and reboot ([host prep](host-prep.md), step 8).

## 8. Updates, backups and going back

**Versions.** FerroSpot follows semantic versions (decision 86). No release
is tagged yet: until `v0.1.0` every image is a development build from `main`,
and it says so. *About*, the status sheet and `GET /api/v1/about` show the
version first and the commit after it, for example *FerroSpot 0.1.0-dev.42
(fbe8c29)*: build 42 after the last release tag (or after the first commit,
while there is none) of the coming 0.1.0. A release candidate reads
*0.1.0-rc.1*, a release *0.1.0*.

Which image tag to follow:

| Tag | What it gets you |
|---|---|
| `:main` | Every merge, as it lands: development builds. What the test beds run, and today the only choice. |
| `:0.1` or `:latest` | Releases only, once they exist: `:0.1` the newest 0.1.x (fixes only), `:latest` the newest release. |
| `:0.1.0`, `:0.1.0-rc.1` | Exactly that release or candidate; never changes. |
| `:sha-<commit>` | Exactly that build of `main`; never changes. |

To pin a version, or to roll back to one, see *Going back to an earlier
image* below: put the tag in `90-pin.conf`, for example
`Image=ghcr.io/gx1400/ferrospot:0.1.0` once that release exists. A 0.x MINOR
step (0.1 to 0.2) may need you to change your config, and its release notes
say how; a PATCH step never does.

**Updates.** With steps 4.3 and 4.4 the hotspot checks hourly for a new
`ghcr.io/gx1400/ferrospot:main` and restarts with it. The few updates that
change how an existing install behaves are listed in the
[upgrade notes](upgrade-notes.md). Rollback (#190):

- The quadlet's health check, `ferrospot --health-check`, runs inside the
  container every minute. It passes when FerroSpot answers
  `/api/v1/health` on loopback and, with a serial modem and the embedded
  MQTT broker, MMDVM-Host has the modem open. Without a config yet, with no
  modem (`kind = "null"`) or with an external broker (`[mqtt] mode =
  "external"`, where FerroSpot can't ask MMDVM-Host for the modem again),
  the answer alone counts. So does a specific non-loopback `FSP_LISTEN`
  with the anonymous view off: the check can't see the modem there and
  passes on the answer alone.
- `Notify=healthy` makes a start wait until the first check passes. A
  container that isn't healthy within 5 minutes (`TimeoutStartSec`) counts
  as a failed start, even if it runs.
- When the restart after an update fails, `podman auto-update` puts the
  previous image back and restarts with it. `sudo journalctl
  _SYSTEMD_USER_UNIT=podman-auto-update.service` shows `rolled back`, and
  `sudo -iu ferrospot podman exec ferrospot ferrospot --health-check`
  prints what the check sees. Every later run tries the newest image
  again, until a fixed one is published; each try runs the broken
  container for up to 5 minutes before it goes back.

Rollback has not been tried on the test beds yet (a broken-tag test is
planned under #190). A modem that stops working while FerroSpot runs
restarts nothing (MMDVM-Host keeps trying to reopen it); only `podman ps`
shows the container as unhealthy. *About* in the web UI shows
which build runs and, with *Check for updates*, whether a newer one exists
(it asks GitHub only when pressed, or daily with `[updates] check_daily =
true`). To update by hand:

```sh
sudo -iu ferrospot podman pull ghcr.io/gx1400/ferrospot:main
sudo systemctl --machine=ferrospot@.host --user restart ferrospot
```

**Monitoring.** To watch the hotspot from Prometheus or Grafana, turn on
`/metrics` with `[metrics] enabled = true` and list the scraper's address in
`allow` ([observability](observability.md)); it is off by default and never
open to anonymous visitors.

To update the quadlet itself, pull the image first (above), then download
the quadlet again as in step 4.2; your drop-in stays. The quadlet's health
check needs an image from #190 or later, which the pull gets. A quadlet
from before #220 has no `Timezone=local`, so a display's clock shows UTC
until you do. One from before #190 has no `AutoUpdate=` line or health
check: keep the `AutoUpdate=registry` in your drop-in until you replace it
(it does no harm afterwards).

**Backups.** Everything that matters is under `/home/ferrospot`:

| Path | What | Secret |
|---|---|---|
| `ferrospot/config/ferrospot.toml` (mode 600) | Your configuration | yes: the network passwords |
| `ferrospot/data/secrets/` (mode 600 files) | Admin accounts (`accounts.json`) and the internal broker passwords | yes |
| `ferrospot/data/tls/` | The self-signed HTTPS key, if you use one | yes |
| `.config/containers/systemd/` | The quadlet and your drop-ins | no |

`ferrospot/data/hostfiles/` is downloaded again by itself. The files belong
to the container's mapped uid, so back up as root and keep the archive
private:

```sh
sudo tar -C /home/ferrospot -czf ~/ferrospot-backup.tar.gz \
  ferrospot/config ferrospot/data/secrets .config/containers/systemd
sudo chown "$USER": ~/ferrospot-backup.tar.gz && chmod 600 ~/ferrospot-backup.tar.gz
```

**Going back to an earlier image.** Every image published from `main` also
gets a tag `sha-<first 7 characters of the commit>`, for example
`ghcr.io/gx1400/ferrospot:sha-ad4c099`. Pin one in a second drop-in (as
`ferrospot`):

```sh
printf '[Container]\nImage=ghcr.io/gx1400/ferrospot:sha-ad4c099\n' \
  > ~/.config/containers/systemd/ferrospot.container.d/90-pin.conf
```

then `daemon-reload` and restart as in step 5. Delete `90-pin.conf` to
return to `main`. If the newer image added settings to your config, the
older one refuses them (*unknown field* above): restore the config from
your backup.

**Staying on one build (opting out of updates).** Auto-update pulls
whatever the tag points to now, so pin the tag *and* its digest:
`Image=ghcr.io/gx1400/ferrospot:sha-ad4c099@sha256:<digest>` in
`90-pin.conf`. With a digest the reference can't change, so
`podman auto-update` never replaces it, while the health check still
holds each start until FerroSpot works. The digest is on the package
page on GitHub, or `podman image inspect --format '{{.Digest}}'
ghcr.io/gx1400/ferrospot:sha-ad4c099` after a pull. Stopping the timer
(`disable --now podman-auto-update.timer`) also stops updates, for every
container of the account.

An image from before #190 has no `--health-check`, so with the current
quadlet its start would never count as healthy. To pin one, add
`HealthCmd=none` and `Notify=false` to `90-pin.conf` as well.

## 9. For developers

- Rules for every contributor and agent: [`AGENTS.md`](../AGENTS.md); how
  work is tracked, reviewed and tested: [methodology](methodology.md);
  conventions: [style guide](style-guide.md).
- **No radio needed:** the [demo](https://ferrospot-demo.nz0p.com/) runs the
  current UI in the browser with simulated data, and the image has a
  simulator mode:
  ```sh
  podman run -d --network host \
    -e FSP_SIMULATOR=1 \
    -e FSP_CONFIG=/usr/share/ferrospot/examples/simulator.toml \
    -e FSP_LISTEN=127.0.0.1:8080 ghcr.io/gx1400/ferrospot:main
  ```
  More in the README, *Simulator* and *Development*.
- **A branch on a real rig.** CI publishes images only from `main` and
  release tags, so build your branch yourself for the rig's architecture
  (`linux/arm64` for a 64-bit Pi, both test beds included, `linux/arm/v7`
  for a 32-bit OS) and load it into `ferrospot`'s image store:
  ```sh
  git clone --recurse-submodules https://github.com/gx1400/FerroSpot.git && cd FerroSpot
  git switch my-branch && git submodule update --init
  podman build --platform linux/arm64 -t localhost/ferrospot:my-branch .
  podman save localhost/ferrospot:my-branch |
    ssh <your admin user>@hotspot.local sudo -iu ferrospot podman load
  ```
  On the rig, pause auto-update and point the quadlet at your image with a
  drop-in (as `ferrospot`):
  ```sh
  printf '[Container]\nImage=localhost/ferrospot:my-branch\n' \
    > ~/.config/containers/systemd/ferrospot.container.d/90-branch.conf
  ```
  ```sh
  sudo systemctl --machine=ferrospot@.host --user stop podman-auto-update.timer
  sudo systemctl --machine=ferrospot@.host --user daemon-reload
  sudo systemctl --machine=ferrospot@.host --user restart ferrospot
  ```
  When you're done, delete `90-branch.conf`, `daemon-reload`, restart, and
  `start` the timer again. Remove the image with
  `sudo -iu ferrospot podman rmi localhost/ferrospot:my-branch`. A later drop-in's
  `Image=` replaces the quadlet's (checked with Podman's quadlet generator,
  `/usr/libexec/podman/quadlet -dryrun -user`); the `podman save | ssh` load
  and building on the Pi itself are **untested**.
- Keep this guide current: a PR that changes install, first start, config
  keys or troubleshooting updates it in the same PR
  ([methodology](methodology.md#documentation)).
