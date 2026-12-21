# Host preparation

Some things can't be done from inside a container: device-tree overlays,
kernel modules and the host user's group membership. They are done once on the
host.

## Raspberry Pi 3/4 with a GPIO MMDVM hat (Phase 1)

> Status: steps 1 to 3 are **untested** on a Pi 3/4 (NFR-10), and so is any
> OS on it. Steps 4 to 7 were tested on 2026-12-19 on a Pi Zero 2 W and a Pi 5
> (sections below), and step 9 on the Zero; step 8 is untested. Step 11 is in
> use on both test beds: HTTPS on 443 with Let's Encrypt certificates since
> 2026-12-19, checked again on 2026-12-20 (#7).

1. Give the hat the full PL011 UART (`/dev/ttyAMA0`) on GPIO 14 and 15. On
   the Pi 3, Pi 4 and Zero 2 W the PL011 (UART0) drives Bluetooth, and the
   header gets the mini UART. `dtoverlay=disable-bt` turns Bluetooth off and
   makes UART0 the primary UART, so `/dev/serial0` points to `ttyAMA0`. Add
   these lines to `/boot/firmware/config.txt` and disable the `hciuart`
   service if there is one (`sudo systemctl disable hciuart`; Raspberry Pi OS
   trixie has none):
   ```text
   dtoverlay=disable-bt
   dtparam=uart0=on
   ```
   These are the Zero 2 W test bed's lines. Raspberry Pi's documentation asks
   only for `disable-bt` and doesn't mention `dtparam=uart0=on` for these
   boards; the test bed hasn't been tried without it. `enable_uart=1` isn't
   needed: it defaults to 1 when the primary UART is a PL011. Sources:
   [Configure UARTs](https://www.raspberrypi.com/documentation/computers/configuration.html#uarts)
   and
   [`enable_uart`](https://www.raspberrypi.com/documentation/computers/config_txt.html#enable_uart).
2. Disable the serial login console (remove `console=serial0,...` from
   `/boot/firmware/cmdline.txt`, or use `raspi-config` → Interface → Serial:
   login shell *no*, hardware *yes*).
3. Reboot, then check `/dev/ttyAMA0` exists and is owned by group `dialout`.
4. Install rootless Podman (Podman 5 or later for the quadlet in step 7;
   Debian 13 and Raspberry Pi OS trixie ship 5.4) and create a dedicated
   unprivileged host user (for example `ferrospot`) whose **only**
   supplementary group is `dialout` (do not add `sudo`, `adm`, `docker`, or
   `wheel`, and leave out `gpio`: firmware flashing (FR-11) is planned as a
   separate opt-in mode, not for the always-on runtime user). Add `i2c` too
   only for an I2C OLED display (step 10). Turn on
   lingering for it, so its systemd user manager, and with it FerroSpot,
   starts at boot without anyone logging in:
   ```sh
   sudo apt install podman
   sudo useradd --create-home --groups dialout --shell /bin/bash ferrospot
   sudo loginctl enable-linger ferrospot
   ```
   The account has no password or SSH key, so run the `systemctl --user`
   commands below from an administrator account, with `--machine`:
   ```sh
   sudo systemctl --machine=ferrospot@.host --user <command>
   ```
   In a real login of that user (if you give it one, for example
   `ssh ferrospot@<host>` with an SSH key), plain `systemctl --user <command>`
   works too. After `su` or `sudo -iu` it fails, because no user session bus
   is set up.
5. As that user, prepare the persistent directories in `~/ferrospot` with
   restrictive permissions before starting the container (and protect the
   config file once created, since it may contain network credentials or API
   keys). With rootless Podman, also hand them to the container's user:
   ```sh
   mkdir -p ~/ferrospot && cd ~/ferrospot
   mkdir -m 0700 config data backup
   # After creating config/ferrospot.toml:
   chmod 0600 config/ferrospot.toml
   # Rootless Podman only:
   podman unshare chown -R 1000:1000 config data backup
   ```
   Rootless Podman maps the container's user (uid 1000) to a high uid on the
   host (for example 100999), so directories owned by the host user look
   root-owned inside the container. Without the `podman unshare chown`, the
   container stops at start with `/data is missing or not writable by uid
   1000`. On the host, `ls -l` then shows the high uid as the owner; that is
   expected. Edit the files through the web UI or API, or with `podman unshare`
   (for example `podman unshare nano config/ferrospot.toml`). Rootful Docker
   needs `sudo chown -R 1000:1000 config data backup` instead.
6. Keep `GroupAdd=keep-groups` (`group_add: [keep-groups]` in
   `compose.example.yaml`). It passes all of the user's groups into the
   container, so only run it as the dedicated `ferrospot` account above, never
   as an interactive user with administrative groups. Only a rootful setup uses
   the numeric GID of `dialout` instead (`getent group dialout`, usually `20`
   on Debian and Raspberry Pi OS); rootless, that GID isn't mapped into the
   container and `/dev/ttyAMA0` can't be opened. Check with `id ferrospot`:
   anything beyond `dialout` (and later `i2c`) ends up in the container too.
7. Start the appliance. **Recommended: the Podman quadlet**
   [`deploy/ferrospot.container`](../deploy/ferrospot.container), a systemd
   unit that starts FerroSpot at boot and restarts it if it stops. As the
   `ferrospot` user (`sudo -iu ferrospot`):
   ```sh
   mkdir -p ~/.config/containers/systemd
   curl -fsSL -o ~/.config/containers/systemd/ferrospot.container \
     https://raw.githubusercontent.com/gx1400/FerroSpot/main/deploy/ferrospot.container
   exit
   ```
   Then from the administrator account (step 4):
   ```sh
   sudo systemctl --machine=ferrospot@.host --user daemon-reload
   sudo systemctl --machine=ferrospot@.host --user start ferrospot
   sudo systemctl --machine=ferrospot@.host --user status ferrospot
   sudo -iu ferrospot podman logs ferrospot   # the container's log
   ```
   The unit is generated from the file, so it needs no `systemctl enable`: its
   `[Install]` section starts it at every boot. Put your own settings (for
   example the LAN listen lines from the file's comments) in a drop-in,
   `~/.config/containers/systemd/ferrospot.container.d/local.conf`, with a
   `[Container]` section, so a newer `ferrospot.container` can replace the old
   one unchanged; a later `Environment=` for the same variable wins. Run
   `daemon-reload` and `restart ferrospot` (with `--machine`, step 4) after
   every change. Podman waits for the host's `network-online.target`
   before it starts the container. The container takes the host's time zone
   (`Timezone=local`), so a display's clock shows local time; Raspberry Pi
   Imager's *Locale* setting sets the host's zone, `sudo timedatectl
   set-timezone <zone>` changes it. Log timestamps stay UTC.

   **Automatic updates** are not on by default: the shipped
   `ferrospot.container` has no `AutoUpdate=` line, so the image only changes
   when you pull it.
   [#190](https://github.com/gx1400/FerroSpot/issues/190) (*planned*) will make
   updates automatic, with rollback. Until then, the test beds add
   `AutoUpdate=registry` to the `[Container]` section of the drop-in and
   enable Podman's timer, which runs `podman auto-update` daily:
   ```sh
   sudo systemctl --machine=ferrospot@.host --user enable --now podman-auto-update.timer
   ```
   They also override the timer to run hourly, and add FerroSpot's
   pre-check so an update waits for a call on air to end (#179); the
   [quick start](quick-start.md), steps 4.2 and 4.3, has the drop-ins.

   **Alternative: compose** (`podman compose up -d` with
   `compose.example.yaml`, or Docker). Under rootless Podman,
   `restart: unless-stopped` does **not** bring the container back after a
   reboot: Podman has no daemon, its `podman-restart.service` only restarts
   containers with `restart: always`, and podman-compose creates no systemd
   unit. Use the quadlet unless something else starts compose at boot. Don't
   run both: they use the same container name.
8. Optional: to use the commented-out memory limit (`PodmanArgs=--memory=256m`
   in the quadlet, `mem_limit` in `compose.example.yaml`), first add
   `cgroup_enable=memory` to `/boot/firmware/cmdline.txt` and reboot.
   Raspberry Pi OS turns the memory cgroup off by default, and Podman then
   refuses to start a container that has a memory limit.
9. On Wi-Fi, turn power save off. With it on, the Wi-Fi chip sleeps between
   beacons, which adds latency spikes to the web UI and API (#196).
   NetworkManager (Raspberry Pi OS) leaves it to the driver, which turns it
   on. As an administrator:
   ```sh
   printf '[connection]\nwifi.powersave = 2\n' |
     sudo tee /etc/NetworkManager/conf.d/90-wifi-powersave-off.conf
   sudo iw dev wlan0 set power_save off   # now; the file covers later connections
   iw dev wlan0 get power_save            # Power save: off
   ```
   `2` means off. The file takes effect the next time the connection comes
   up (at the latest after the next boot); `iw` (package `iw`) changes the
   running link without dropping it. In one test on the Pi Zero 2 W test
   bed, this cut the slowest of 60 status requests from 1042 ms to 125 ms
   (median 11 ms both times).
10. Optional, an I2C OLED display (`[display] type = "oled"`, decision 28):
    a 0.96" SSD1306 or 1.3" SH1106 128x64 module at address `0x3c` on the
    header's I2C pins (SDA GPIO 2, SCL GPIO 3). As an administrator:
    ```sh
    # Turn on the I2C bus (/dev/i2c-1); or raspi-config → Interface → I2C.
    echo 'dtparam=i2c_arm=on' | sudo tee -a /boot/firmware/config.txt
    sudo usermod -aG i2c ferrospot      # the device belongs to group i2c
    sudo reboot
    # After the reboot (package i2c-tools): the display answers at 3c.
    ls -l /dev/i2c-1                    # crw-rw---- root i2c
    sudo i2cdetect -y 1
    ```
    Then pass the device into the container: in the quadlet's drop-in
    (step 7) add `AddDevice=/dev/i2c-1:/dev/i2c-1` to the `[Container]`
    section; in compose, add `/dev/i2c-1:/dev/i2c-1` under `devices`.
    `keep-groups` (step 6) brings the `i2c` group along; rootful Docker needs
    the numeric GID of `i2c` in `group_add` (`getent group i2c`). The display
    needs nothing else: no `/dev/mem`, no `gpio` group, no privileges.
    FerroSpot always uses `/dev/i2c-1` inside the container; a display on
    another bus is mapped there (`AddDevice=/dev/i2c-3:/dev/i2c-1`). Restart
    the container, then turn the display on under `[display]`. If the
    display stays dark, `podman logs ferrospot` shows why (for example
    `OLED: cannot open /dev/i2c-1`).
11. Optional, HTTPS on a port below 1024 (for example `port = 443` under
    `[web.tls]` instead of the default 8443; README, *HTTPS*). A rootless
    container can't listen on a port below 1024 unless the kernel lets
    unprivileged users do so (`net.ipv4.ip_unprivileged_port_start`, 1024 by
    default). As an administrator, allow ports from 443 up:
    ```sh
    echo 'net.ipv4.ip_unprivileged_port_start = 443' |
      sudo tee /etc/sysctl.d/99-ferrospot-https.conf
    sudo sysctl --system   # now; the file covers later boots
    ```
    This lets every user on the host listen on those ports. The alternative
    needs no host change: keep the HTTPS port at 1024 or above, such as the
    default 8443.
12. Optional, keep logs across reboots. FerroSpot writes no log files of its
    own: everything goes to stdout, then through Podman's journald log
    driver into the systemd journal. Raspberry Pi OS keeps the journal in
    RAM by default, so a reboot loses it. To keep it on the SD card with
    bounded size, as both test beds do, add a journald drop-in as an
    administrator:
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
    sudo systemctl restart systemd-journald
    ```
    The size limits bound the SD card's space and wear. The age limit
    matters too: the logs hold callsigns and IP addresses, so they are kept
    for 30 days at most. On the Pi 5 test bed the journal grows by about
    800 lines an hour, 24 to 29 MB a day, mostly SSH and `sudo` entries, so
    50 MB lasts about the 30 days.

## Raspberry Pi Zero 2 W with a GPIO MMDVM hat

> Status: **tested** on 2026-12-19 (#7): Pi Zero 2 W, 64-bit Raspberry Pi OS
> trixie (Debian 13, kernel 6.18 `rpi-v8`, `uname -m` `aarch64`, `dpkg`
> `arm64`, the `linux/arm64` image), Podman 5.4.2, MMDVM_HS_Hat v1.6.1
> (simplex) on `/dev/ttyAMA0` at 115200 baud, YSF, quadlet from step 7. This
> is the floor board (NFR-1); the measured memory is within its budgets.
> 32-bit Raspberry Pi OS and the `linux/arm/v7` image are **untested** on a
> board. (Corrected 2026-12-20: this said 32-bit; the test bed has run 64-bit
> since its install on 2026-12-17.)

1. Same as step 1 of the Pi 3/4: the Zero 2 W's Bluetooth also sits on the
   PL011 UART. In `/boot/firmware/config.txt`:
   ```text
   dtoverlay=disable-bt
   dtparam=uart0=on
   ```
   The test bed also has `dtparam=i2c_arm=on` for its OLED display (step 10
   above; `i2cdetect -y 1` finds an SSD1306 at `0x3c`). The radio doesn't
   need it.
2. No serial console on that UART: `/boot/firmware/cmdline.txt` must not have
   `console=serial0,...` (on the test bed it has only `console=tty1`).
3. Reboot, then check `ls -l /dev/serial0` points to `ttyAMA0` and that
   `/dev/ttyAMA0` belongs to group `dialout`.
4. Then follow steps 4 to 12 of the Pi 3/4 section above.

Measured on the test bed: 415 MiB of RAM usable, the image pull takes about
40 s, the FerroSpot stack uses about 21 MiB PSS and 2.6 % of one core, and the
modem is open about 37 s after the kernel starts (see
[`resource-budgets.toml`](resource-budgets.toml)).

Power (any Pi, #443): a weak supply makes the modem drop out or the Pi
restart. FerroSpot's System health shows *Power: Under-voltage seen* when
the Pi reports one, with no setup: it reads the kernel's `rpi_volt` hwmon,
which `/sys` shows read-only inside the container. To check that the host
has it: `grep -l rpi_volt /sys/class/hwmon/hwmon*/name`. Use the official
5 V supply (2.5 A for the Zero 2 W and 3B+) with a short, thick cable, and
power the modem hat from the Pi.

## Raspberry Pi 5 with a GPIO MMDVM hat

> Status: **tested** on 2026-12-19 (#7): Pi 5 4 GB, 64-bit Raspberry Pi OS
> trixie (Debian 13, kernel 6.18, `aarch64`, the `linux/arm64` image), Podman 5.4.2, MMDVM_HS_Dual_Hat v1.6.1 (duplex) on
> `/dev/ttyAMA0` at 115200 baud, DMR on BrandMeister, quadlet from step 7.

1. Turn on UART0 for the hat (`/dev/ttyAMA0`): add `dtparam=uart0=on` to
   `/boot/firmware/config.txt`. Unlike the Pi 3/4, Bluetooth doesn't use this
   UART, so `disable-bt` and the `hciuart` step are not needed.
2. The serial console is optional here: on the Pi 5, `/dev/serial0` points to
   the separate debug UART (`ttyAMA10`, the three-pin connector), not to the
   hat's `ttyAMA0`, so `console=serial0,...` in `cmdline.txt` doesn't get in
   the way.
3. Reboot, then check `/dev/ttyAMA0` exists and belongs to group `dialout`.
4. Then follow steps 4 to 12 of the Pi 3/4 section above.

## M17 Project SX1255 shield

> Status: **tested for receive only** on 2026-12-19 (#270): rev A shields on a
> Pi 4, a CM4 and a Pi Zero 2 W, Raspberry Pi OS trixie, m17-gateway v0.11.7
> in rootless Podman. **TX is untested** (#278). The image ships m17-gateway
> v0.11.7 as the `m17-gateway` service (#274); FerroSpot running it on the
> shield is **untested** on hardware until the first test-bed run.

The shield (#268) has no modem MCU: the SX1255 sends I/Q over I2S (the Pi is
the I2S slave) and is set up over SPI. It does M17 only, in 400–510 MHz
(decision 51).

1. Build the vendor overlay from
   [SX1255_HAT-hw](https://github.com/M17-Project/SX1255_HAT-hw)
   `sw/overlay/sx1255-hat.dts`. Rev A has no ID EEPROM, so the overlay has to
   be named in `config.txt`. Rev B loads it from its EEPROM.
   ```sh
   dtc -@ -I dts -O dtb -o sx1255-hat.dtbo sx1255-hat.dts
   sudo cp sx1255-hat.dtbo /boot/firmware/overlays/
   ```
2. In `/boot/firmware/config.txt`, add the overlay and keep the shield's
   DIO/reset lines as inputs with pull-downs until a driver claims them.
   Turn HDMI audio off, so no other card can be picked for TX:
   ```text
   dtoverlay=vc4-kms-v3d,noaudio
   dtoverlay=sx1255-hat
   gpio=22-25=ip,pd
   ```
   The overlay turns on SPI0 (CE0 only) and I2S itself; `dtparam=spi=on` and
   `dtparam=i2s=on` aren't needed. The M17 installer's
   `genericstereoaudiocodec` overlay also works, but gives a generic card name
   and a second `spidev`.
3. Reboot, then check:
   - `/dev/spidev0.0` exists (group `spi`) and is the only `spidev`;
   - `/proc/asound/cards` lists `SX1255` (card 1 on a Pi 4, behind the
     headphone jack; card 0 on the CM4 and the Zero 2 W);
   - the SX1255 version register `0x07` reads `0x11` (read-only SPI access).
4. The container needs `/dev/spidev0.0`, `/dev/gpiochip0` and `/dev/snd`, and
   the runtime user needs groups `spi`, `gpio` and `audio` (kept with
   `GroupAdd=keep-groups`). In a quadlet drop-in
   (`~/.config/containers/systemd/ferrospot.container.d/20-sx1255.conf`):
   ```ini
   [Container]
   AddDevice=/dev/spidev0.0:/dev/spidev0.0
   AddDevice=/dev/gpiochip0:/dev/gpiochip0
   AddDevice=/dev/snd:/dev/snd
   ```
   Without one of them the `m17-gateway` service idles and its log says which
   device is missing.
5. In `ferrospot.toml`, the radio is `[modem] kind = "sx1255"` with M17 on
   (start from [`examples/sx1255.toml`](../examples/sx1255.toml)):
   ```toml
   [modem]
   kind = "sx1255"          # every other key optional, upstream defaults
   dac_gain_db = -9         # lowest transmit level for a first test
   mixer_gain_db = -37.5

   [rf]
   rx_frequency_hz = 433475000   # 400-510 MHz, inside your band
   tx_frequency_hz = 433475000

   [m17]
   enabled = true
   reflector = "M17-M17"    # from M17Hosts.txt; leave out for RF only
   module = "C"
   ```
   DMR and YSF must be off on this radio.

Measured receiving with m17-gateway (10 min): Pi 4 and CM4 8.3 % of one core,
Pi Zero 2 W 20.7 %, about 10–11 MiB RSS on each.

## GPS from gpsd (optional, any board)

FerroSpot can read the station position and the time from a
[gpsd](https://gpsd.io/) server (#284, decision 67): on the hotspot itself
with a USB GPS receiver, or on another machine on your network that has one.
FerroSpot is only a gpsd **client** over TCP (port 2947). The receiver stays
with gpsd, so the container needs no device, no group and no extra rights,
and nothing changes in its options.

FerroSpot **checks** the host clock against GPS time and warns in System
health above 1 s; it never sets the clock (it runs without root). It compares
with gpsd's `TOFF` report, the host's time when each second's first data came
from the receiver, not with the moment the fix arrives: an NMEA receiver
sends the fix only after the whole second's sentences, 1.1 s late on a QLG2 at
9600 baud. `TOFF` still includes the receiver's own delay before it starts
sending (0.5 s on the QLG2), so *In step* means within a second, not exact. A Pi has no
real-time clock and starts with the time it had at shutdown until NTP answers,
which upsets DMR and YSF timing. To set the clock from GPS, use chrony as
below.

> Status: the FerroSpot side is tested against gpsd's own recorded sessions
> (`crates/ferrospot/src/gps/fixtures/`); a live gpsd on the test beds and the
> chrony setup below are **untested** (NFR-10). The chrony lines are gpsd's
> documented ones (gpsd's *Time Service HOWTO*).

1. **gpsd on the machine with the receiver** (Raspberry Pi OS / Debian):
   ```sh
   sudo apt install -y gpsd gpsd-clients
   ```
   In `/etc/default/gpsd`, name the receiver and start reading it at boot,
   not only when a client connects (`-n`), so chrony always gets time:
   ```text
   DEVICES="/dev/ttyACM0"
   GPSD_OPTIONS="-n"
   USBAUTO="false"
   ```
   Check it with `gpsmon` or `cgps -s`: a `3D` fix and the satellites in view.
2. **Only if FerroSpot runs on another machine:** let gpsd listen on the
   network. Debian starts gpsd through `gpsd.socket`, which listens on
   loopback only. Add an override:
   ```sh
   sudo mkdir -p /etc/systemd/system/gpsd.socket.d
   sudo tee /etc/systemd/system/gpsd.socket.d/listen.conf <<'CONF'
   [Socket]
   ListenStream=
   ListenStream=/run/gpsd.sock
   ListenStream=0.0.0.0:2947
   CONF
   sudo systemctl daemon-reload
   sudo systemctl restart gpsd.socket gpsd
   ```
   gpsd has no login, and anyone who can reach port 2947 gets your exact
   position: keep it on your LAN (firewall the port from anywhere else).
   From the hotspot, `nc -w 3 <gpsd-host> 2947` must print a line starting
   with `{"class":"VERSION"`.
3. **chrony from gpsd** (on the machine with the receiver), so that host's
   clock follows GPS. `sudo apt install -y chrony` (it replaces
   `systemd-timesyncd`), then add to `/etc/chrony/chrony.conf`:
   ```text
   # Time from the NMEA sentences, through gpsd's shared memory. Coarse
   # (tens of milliseconds, depending on the receiver): measure the offset
   # against internet servers with `chronyc sourcestats` and set it here.
   refclock SHM 0 refid NMEA offset 0.0 delay 0.2 noselect
   # With a receiver that has a PPS output wired to the host: gpsd writes
   # each pulse to this socket, and that is accurate to microseconds.
   #refclock SOCK /run/chrony.ttyACM0.sock refid PPS precision 1e-7 prefer
   # Serve the time to your LAN (your network's range).
   allow 192.168.0.0/16
   ```
   Then `sudo systemctl restart chrony gpsd`. `chronyc sources` lists `NMEA`
   (and `PPS`); `chronyc tracking` shows the offset. Without PPS, keep at
   least one internet server in the file and NMEA as `noselect`: NMEA time
   alone is too coarse to discipline a clock well, but it is fine for
   FerroSpot's check.
4. **Other hosts** (a hotspot without the receiver): point their NTP client at
   the machine from step 3. With the Pi's default `systemd-timesyncd`:
   ```sh
   sudo mkdir -p /etc/systemd/timesyncd.conf.d
   printf '[Time]\nNTP=<gpsd-host>\n' | sudo tee /etc/systemd/timesyncd.conf.d/gps.conf
   sudo systemctl restart systemd-timesyncd
   timedatectl timesync-status
   ```
   With chrony there, `server <gpsd-host> iburst prefer` in `chrony.conf`.
5. **FerroSpot:** `[gps] enabled = true` and `host = "<gpsd-host>"`
   (`127.0.0.1` when gpsd runs on the hotspot itself; the container uses the
   host's network), in the config file or in Settings → GPS, which has a
   connection test. The README's *GPS (gpsd)* lists every setting. System
   health then shows the gpsd connection, the fix and the clock offset.

The cost on the hotspot is small: one TCP connection, about one `TPV` and one
`SKY` line (each under 2 KB of JSON) a second, and only the latest of each is
kept. The browser draws the optional Satellites card; the server sends the
page an update at most every 5 s.

## Later phases

- SX1255 shield via MMDVM-IQ for DMR/YSF (#277).
- udev rules for stable USB modem names (`/dev/serial/by-id/...`).
