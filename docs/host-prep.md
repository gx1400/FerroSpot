# Host preparation

Some things can't be done from inside a container: device-tree overlays,
kernel modules and the host user's group membership. They are done once on the
host.

## Raspberry Pi 3/4 with a GPIO MMDVM hat (Phase 1)

> Status: steps 1 to 3 were checked on a Pi 4 with an MMDVM_HS_Dual_Hat on
> the header, as far as the modem answering `GET_VERSION` on `/dev/ttyAMA0`
> (2026-12-22, #7); the boot-time reset in step 3 is untested across a cold
> boot. **On air through a Pi 3/4 GPIO hat is untested** (NFR-10); the Pi
> 4's on-air tests used a USB modem
> ([USB-connected MMDVM modem](#usb-connected-mmdvm-modem-any-board)).
> The test beds' accounts have more groups than step 4 allows (`sudo`,
> `adm`, `gpio` and others): that is a test-bed deviation, not advice.
> Steps 4 to 7 were tested on 2026-12-19 on a Pi Zero 2 W and a Pi 5
> (sections below), and steps 5 to 7 (without automatic updates) on
> 2026-12-22 on the Pi 4 with the USB modem; step 9 on the Zero; step 8 is
> untested. Steps 9, 11 and 12 match the Pi 4 test bed.
> Step 11 is in use on the Zero and Pi 5 test beds: HTTPS on 443 with Let's
> Encrypt certificates since 2026-12-19, checked again on 2026-12-20 (#7).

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
   only for `disable-bt`, and on the Pi 4 that is enough: the Pi 4 test bed
   has `dtoverlay=disable-bt` and `enable_uart=1` but no `dtparam=uart0=on`,
   `/dev/serial0` points to `ttyAMA0` and the hat answers. `enable_uart=1`
   isn't needed: it defaults to 1 when the primary UART is a PL011. The
   `bluetooth` service may stay enabled: after `disable-bt` there is no
   adapter for it to use. Sources:
   [Configure UARTs](https://www.raspberrypi.com/documentation/computers/configuration.html#uarts)
   and
   [`enable_uart`](https://www.raspberrypi.com/documentation/computers/config_txt.html#enable_uart).

   **Keep every `config.txt` line under 98 characters**, comments included.
   The firmware reads only the first 98 characters of a line and silently
   drops the rest, and on one test bed a long comment swallowed the line
   after it (`dtoverlay=sx1255-hat`) for three boots. `tee -a` appends to the
   end of the file, so the lines land in whatever section comes last (`[all]`
   on a fresh image). Before every reboot, check (expect no output):
   ```sh
   awk 'length>=98' /boot/firmware/config.txt
   ```
2. No serial login console on that UART. Raspberry Pi Imager's trixie images
   have none (`cmdline.txt` holds only `console=tty1`), so check first, as
   an administrator:
   ```sh
   grep -o 'console=[^ ]*' /boot/firmware/cmdline.txt   # console=tty1 only
   systemctl list-units 'serial-getty@*'                 # 0 loaded units
   ```
   Only if the check finds `console=serial0,...` or a `serial-getty@` unit,
   remove it (`raspi-config` → Interface → Serial: login shell *no*,
   hardware *yes*).
3. Reboot, then check `/dev/ttyAMA0` exists and is owned by group `dialout`.

   **Some hats need a reset at every boot.** The Pi 4 test bed's
   MMDVM_HS_Dual_Hat stayed silent after every power-up until its MCU was
   reset: NRST (GPIO 21) pulsed low for about 100 ms with BOOT0 (GPIO 20)
   low. WPSD and Pi-Star do this at boot; FerroSpot doesn't yet (#662). The
   Pi 5 and Zero 2 W test beds' hats answer without it. If FerroSpot's modem
   probe finds nothing on `/dev/ttyAMA0`, add this root unit once the
   account of step 4 exists, as an administrator, as
   `/etc/systemd/system/mmdvm-hat-reset.service`:
   ```ini
   [Unit]
   Description=Reset the GPIO MMDVM hat (BOOT0 low, NRST pulse)
   After=local-fs.target
   # Before the user manager that starts the container: id -u ferrospot
   Before=user@1001.service

   [Service]
   Type=oneshot
   RemainAfterExit=yes
   ExecStart=/usr/bin/pinctrl set 20 op dl
   ExecStart=/usr/bin/pinctrl set 21 op dl
   ExecStart=/bin/sleep 0.1
   ExecStart=/usr/bin/pinctrl set 21 op dh
   ExecStart=/bin/sleep 0.3
   ExecStart=/usr/bin/pinctrl set 21 ip pd
   ExecStart=/usr/bin/pinctrl set 20 ip pd

   [Install]
   WantedBy=multi-user.target
   ```
   Put the account's uid in `Before=`, then run `sudo systemctl
   daemon-reload` and `sudo systemctl enable --now mmdvm-hat-reset`. It
   runs as root, so the account still needs no `gpio` group. These hats
   have no BOOT0 pull-down of their own: the Pi's default pull-down on
   GPIO 20 keeps the MCU out of its ROM bootloader, so never pull GPIO 20
   up. A `gpio=` line in `config.txt` only sets a fixed
   level and can't pulse, which is why this is a unit. Tested by hand on the
   Pi 4 test bed (`GET_VERSION` answers after the pulse); the unit across a
   cold boot is untested.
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
   loginctl show-user ferrospot -p Linger   # Linger=yes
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
   Inside the container the device then looks unusable, but it isn't:
   `ls -l` shows it as `nobody:nogroup 0660` and the process's extra group
   as 65534, because the host's `dialout` has no name in the container's user
   namespace. The kernel still checks the host group, so the modem opens
   (seen on the Pi 4 test bed with a USB modem, 2026-12-22).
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

   **Automatic updates, with rollback** (#190): the shipped
   `ferrospot.container` has `AutoUpdate=registry` and a health check, so
   once Podman's timer is on, `podman auto-update` pulls each new image and
   goes back to the previous one when the new container doesn't turn
   healthy. Turn the timer on once (it runs daily):
   ```sh
   sudo systemctl --machine=ferrospot@.host --user enable --now podman-auto-update.timer
   ```
   For updates sooner than daily, change the timer with a drop-in, and add
   FerroSpot's pre-check
   ([`50-ferrospot-wait-idle.conf`](../deploy/podman-auto-update.service.d/50-ferrospot-wait-idle.conf)),
   so an update waits for a call on air to end (#179). The
   [quick start](quick-start.md), steps 4.3 and 8, has both drop-ins (it
   runs the timer hourly) and how rollback works. The test beds run the
   timer more often still, with the same pre-check. The pre-check asks the
   container named `ferrospot`: with another `ContainerName=` (two radios
   on one host, below), change the name in your copy of the drop-in, or the
   check fails and the update goes ahead without waiting (#661).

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
    # Keep config.txt lines under 98 characters (step 1).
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
    Raspberry Pi OS ships its own journald drop-in with `Storage=volatile`
    (`systemd-analyze cat-config systemd/journald.conf` lists it). journald
    reads all drop-ins in file-name order, whatever their directory, and the
    last setting wins, so name yours so that it sorts after that one: `50-`
    does on the test beds. The same command shows that yours comes last.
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
> D-Star tested on 2026-12-22 (#7): RF in, echo, and a link to REF030 C over
> DPlus once the callsign was registered with the US Trust (#635). The hat
> now runs v1.6.2 (M17, GitID `4c8bdfc`); the 2026-12-19 tests ran v1.6.1.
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
> Since then the hat runs v1.6.2 (M17, GitID `4c8bdfc`) and the kernel is
> `6.18.65+rpt-rpi-2712` (2026-12-23).

1. Turn on UART0 for the hat (`/dev/ttyAMA0`): add `dtparam=uart0=on` to
   `/boot/firmware/config.txt`. Unlike the Pi 3/4, Bluetooth doesn't use this
   UART, so `disable-bt` and the `hciuart` step are not needed.
2. The serial console is optional here: on the Pi 5, `/dev/serial0` points to
   the separate debug UART (`ttyAMA10`, the three-pin connector), not to the
   hat's `ttyAMA0`, so `console=serial0,...` in `cmdline.txt` doesn't get in
   the way.
3. Reboot, then check `/dev/ttyAMA0` exists and belongs to group `dialout`.
4. Then follow steps 4 to 12 of the Pi 3/4 section above.

## USB-connected MMDVM modem (any board)

> Status: **tested** on 2026-12-22 (#7, #232): Pi 4 4 GB, 64-bit Raspberry
> Pi OS trixie (kernel 6.18 `rpi-v8`, the `linux/arm64` image), Podman 5.4.2
> rootless, quadlet from step 7, an MMDVM_HS_Hat v1.6.2 (simplex) behind a
> CH340 USB bridge (`1a86:7523`, driver `ch341-uart`) at 115200 baud.
> FerroSpot's modem probe (first-run setup) found it, and **DMR and YSF
> passed on air both ways** (image `fc9da709`); YSF has run on it since
> 2026-12-23. Other bridges (CP2102, FT232), boards with native USB,
> compose, Docker, hosts other than a Pi, two modems on one host and
> unplugging the modem while it runs (#232) are **untested**.

A USB modem doesn't use the header's UART, so steps 1 to 3 of the Pi
sections don't apply: Bluetooth and the serial console can stay as they are.
A hat wired to its own USB-serial adapter needs one with **3.3 V** logic: a
5 V adapter can damage the hat.

1. **Find the modem's stable name.** Plug it in, then as an administrator:
   ```sh
   ls -l /dev/serial/by-id/
   # usb-1a86_USB_Serial-if00-port0 -> ../../ttyUSB0
   ls -l /dev/ttyUSB0       # crw-rw---- 1 root dialout ...
   ```
   The kernel's `ttyUSB0`/`ttyACM0` numbers follow the order the devices
   appear in, so they can change at boot or after replugging. udev's
   `/dev/serial/by-id/` names (and `/dev/serial/by-path/`, by USB port)
   stay the same. The device belongs to group `dialout`, as the hat's UART
   does, so the account of step 4 (only `dialout`) and `keep-groups`
   (step 6) work unchanged.
2. **Two modems with the same name.** CH340 bridges have no serial number,
   so every CH340 gets the same by-id name, and only one of them keeps it.
   With two of them, tell them apart by USB port instead. The by-path name
   (for example `platform-fd500000.pcie-pci-0000:01:00.0-usb-0:1.2:1.0-port0`)
   contains `:`, which Podman's device option uses as its separator, so give
   the port a name without one with a udev rule, as an administrator
   (untested; take the `ID_PATH` value from
   `udevadm info /dev/ttyUSB1 | grep ID_PATH=`):
   ```sh
   echo 'SUBSYSTEM=="tty", ENV{ID_PATH}=="platform-fd500000.pcie-pci-0000:01:00.0-usb-0:1.2:1.0", SYMLINK+="mmdvm-usb2"' |
     sudo tee /etc/udev/rules.d/99-ferrospot-modem.rules
   sudo udevadm control --reload && sudo udevadm trigger --subsystem-match=tty
   ls -l /dev/mmdvm-usb2    # -> ttyUSB1
   ```
   Then use `/dev/mmdvm-usb2` in step 3.
3. **Pass it into the container under a fixed name.** In the quadlet's
   drop-in (step 7), as `ferrospot`:
   ```ini
   [Container]
   AddDevice=/dev/serial/by-id/usb-1a86_USB_Serial-if00-port0:/dev/ttyUSB0
   ```
   With compose, put
   `/dev/serial/by-id/usb-1a86_USB_Serial-if00-port0:/dev/ttyUSB0` under
   `devices:`. Podman follows the link when the container starts, so inside
   the container the modem is always `/dev/ttyUSB0`, whichever number the
   host gave it. Use a `ttyUSB` or `ttyACM` name inside: those are the
   names the first-run setup's modem search lists. Then, in the config:
   ```toml
   [modem]
   kind = "serial"
   port = "/dev/ttyUSB0"
   speed = 115200
   ```
   The MMDVM_HS hats answer at 115200; the first-run setup's probe reports
   the speed it found. Some other boards and firmware builds use 460800
   (untested). At the wrong speed the port opens but the modem doesn't
   answer: the dashboard's Radio card shows the modem closed with "The
   modem does not answer", and MMDVM-Host's log says it couldn't read the
   firmware version. Run the first-run setup's modem search again, or try
   the other speed in Settings → Radio.

   The shipped quadlet also passes `/dev/ttyAMA0`. A Pi always has it; on a
   host without it Podman doesn't start the container (untested), so
   remove that line from your copy of `ferrospot.container` there, and
   again whenever you replace the file. Rootful Docker uses `dialout`'s
   numeric group ID instead of `keep-groups` (step 6).
4. **Plug the modem in before the container starts.** The device is bound
   when the container starts. After unplugging and replugging it, restart
   the container (`restart ferrospot`, with `--machine`, step 4). FerroSpot
   doesn't follow a replugged modem by itself yet (#232). When the
   configured port doesn't exist inside the container, MMDVM-Host isn't
   started: the container log says once
   `MMDVM-Host: modem port /dev/ttyUSB0 doesn't exist in the container`,
   and MMDVM-Host starts as soon as the port appears. Until then the
   dashboard shows the modem's state as unknown.
5. **The modem's Nextion header still works.** A Nextion screen on the
   modem board's header talks through the same USB link, so
   `display.port = "modem"` (Settings → Screen) works as it does on a hat
   (untested over USB).
6. **Flashing the modem's firmware** isn't something FerroSpot does over
   USB. A hat behind a USB-serial adapter has no BOOT0 and reset lines
   from the Pi's header; flash it with the adapter's DTR and RTS lines
   wired to those pins, or on a Pi's header. Boards with native USB
   (STM32 with a USB port) are flashed in DFU mode with the vendor's tool.
   Stop FerroSpot first (`stop ferrospot`, with `--machine`, step 4), so
   nothing else holds the port.

#### Other hosts: virtual machines and Unraid

These are untested; each passes the USB device to the system that runs
FerroSpot, which then follows steps 1 to 4.

- **Proxmox VE:** in the VM's *Hardware*, *Add → USB Device*, choose
  *Use USB Vendor/Device ID* and the modem (`1a86:7523` for a CH340). By
  ID, the VM keeps the modem whichever port it is in; by port, it keeps
  that port. Two CH340s need *Use USB Port*.
- **libvirt (virt-manager, `virsh`):** add a USB host device, for example
  with `virsh attach-device <vm> modem.xml --persistent` and
  ```xml
  <hostdev mode="subsystem" type="usb" managed="yes">
    <source><vendor id="0x1a86"/><product id="0x7523"/></source>
  </hostdev>
  ```
- **Unraid (Docker):** in the container template, add a *Device* entry
  with the host path `/dev/serial/by-id/<modem>` and the container path
  `/dev/ttyUSB0` (Docker's `--device=<by-id>:/dev/ttyUSB0`). Unraid runs
  Docker as root, so add the device's group as an extra parameter,
  `--group-add=<gid>`, with the number `stat -c %g /dev/ttyUSB0` prints on
  the Unraid console; without it the container's user can't open the port.
  Unraid's kernel also needs a driver for the bridge: the modem is listed
  in `ls /dev/serial/by-id/` when it has one.

### Two radios on one host

The Pi 4 test bed has a USB MMDVM modem and a GPIO MMDVM hat, each in a
FerroSpot container of its own (`ferrospot-mmdvm` on air, `ferrospot-hat`
with no mode on). The same layout fits a USB modem next to an SX1255
shield. Steps 4 to 7 then apply to each one, with these differences
(written from the test bed's setup, not run as written):

- **One quadlet file per radio,** each with its own `ContainerName=`, its
  own directories in its `Volume=` lines and only its own radio's devices
  (the USB modem's container doesn't need the shipped `/dev/ttyAMA0`).
- **One auto-update pre-check per container name** (step 7): the shipped
  drop-in checks only `ferrospot` (#661).
- **Different ports:** both containers use the host's network, so each
  needs its own `FSP_LISTEN` port, `FSP_TLS_PORT` (with HTTPS) and
  `FSP_MQTT_PORT` (README, *Configuration*). Behind one reverse proxy, give
  each its own `FSP_BASE_PATH` or host name
  ([reverse proxies](reverse-proxy.md)). Two MMDVM modems on one host also
  share the gateways' local UDP ports, which FerroSpot doesn't change: that
  case is untested.
- **One account per radio** keeps the groups apart: `keep-groups` passes
  every group of the account into its container, so one account for both
  radios gives each container the other's groups too (with a shield,
  `spi`, `gpio` and `audio` next to `dialout`). The test bed runs both under
  one account, which step 4 advises against.

## M17 Project SX1255 shield

> Status: **tested for receive only** on 2026-12-19 (#270): rev A shields on a
> Pi 4, a CM4 and a Pi Zero 2 W, Raspberry Pi OS trixie, the vendor overlay
> and the lines of step 3, m17-gateway v0.11.7 in rootless Podman, 10 minutes
> of receive at 433.475 MHz. **TX is untested** (#278). The image ships
> m17-gateway as the `m17-gateway` service (#274); FerroSpot running it on the
> shield is **untested** on hardware until the first test-bed run. The Pi 5
> and rev B shields are **untested**. The commands below follow the upstream
> sources and #270's findings but haven't been run as written on a test bed
> (NFR-10); only step 2's compile was checked, in a trixie container.

> **Don't transmit yet.** Until the TX test plan (#278) has run, use the
> shield for receive only: no reflector, `announce_links = false`,
> `duplex = false` (simplex: the same frequency twice), and no calls to
> `ECHO` or `INFO` ([SX1255 quick start](quick-start-sx1255.md), step 6).
> A duplex hotspot repeats every call it hears, reflector or not.
> FerroSpot can't switch m17-gateway's transmitter off (#279), so these
> settings make sure it has nothing to send.

The shield (#268) has no modem MCU: the SX1255 sends I/Q over I2S (the Pi is
the I2S slave) and is set up over SPI. It does M17 only, in 400–510 MHz
(decision 51). The overlay comes from
[M17-Project/SX1255_HAT-hw](https://github.com/M17-Project/SX1255_HAT-hw),
`sw/overlay/sx1255-hat.dts`, pinned here at commit
[`b6d1242`](https://github.com/M17-Project/SX1255_HAT-hw/blob/b6d1242f0f9aaac7383565cf54f018abc73513d8/sw/overlay/sx1255-hat.dts)
(GPL-2.0, like the kernel's overlays). It sets up SPI0 with one chip select
(`/dev/spidev0.0`), I2S with the SX1255 driving the clocks, an ALSA card
named `SX1255` (device 0 receive, device 1 transmit) and names for the
shield's GPIO lines (reset on GPIO 25).

All commands run in your administrator login.

1. **Does the shield load its own overlay?** Rev B shields have an ID EEPROM
   that can hold the overlay; the Pi's firmware loads it at boot. Rev A has
   none. With the shield fitted and Raspberry Pi OS booted once:
   ```sh
   cat /proc/device-tree/hat/product; echo
   ```
   - `SX1255 HAT rev B` (or any product name with `SX1255`): the EEPROM
     loads the overlay and sets GPIO 22–25. Skip step 2 and the
     `dtoverlay=sx1255-hat` and `gpio=` lines of step 3. A rev A with an ID
     EEPROM fitted and written
     ([SX1255_HAT-hw#3](https://github.com/M17-Project/SX1255_HAT-hw/issues/3))
     counts as rev B here.
   - `No such file or directory`: no written EEPROM. This is every rev A, and
     a rev B whose EEPROM hasn't been written yet (upstream's instructions
     expect a new board to be blank). Do step 2 and all of step 3.
2. **Build the overlay** (rev A, or a blank EEPROM). It isn't part of
   Raspberry Pi OS, so compile it from the pinned upstream source with the
   device-tree compiler (`dtc`, Debian package `device-tree-compiler`). The
   checksum makes sure you build exactly the file these steps were written
   for:
   ```sh
   sudo apt install -y device-tree-compiler
   curl -fsSLO https://raw.githubusercontent.com/M17-Project/SX1255_HAT-hw/b6d1242f0f9aaac7383565cf54f018abc73513d8/sw/overlay/sx1255-hat.dts
   echo 'ba2acc1b4dcc509204943f5a5d8f48a967dd974a4ca6a25246ce54366fb6701e  sx1255-hat.dts' | sha256sum -c -
   # sx1255-hat.dts: OK
   dtc -@ -I dts -O dtb -o sx1255-hat.dtbo sx1255-hat.dts
   sudo install -m 0644 sx1255-hat.dtbo /boot/firmware/overlays/
   ```
   `dtc` prints nothing when it succeeds (checked with `dtc` 1.7.2, the
   trixie package; the `.dtbo` is about 3 KB). If `sha256sum` says `FAILED`,
   stop: the download isn't the pinned file. Open an issue rather than
   building something else. Upstream's own `hat-eeprom.sh install-overlay`
   does the same from a `git clone` of its repository (it also needs
   `raspi-utils-eeprom`) and adds the same lines as step 3.
3. **`config.txt`.** Raspberry Pi OS already has `dtoverlay=vc4-kms-v3d`;
   add `noaudio` to it, which turns HDMI audio off so no HDMI card can be
   picked for the radio's I/Q:
   ```sh
   sudo sed -i 's/^dtoverlay=vc4-kms-v3d$/dtoverlay=vc4-kms-v3d,noaudio/' /boot/firmware/config.txt
   grep '^dtoverlay=vc4' /boot/firmware/config.txt   # dtoverlay=vc4-kms-v3d,noaudio
   ```
   If `grep` prints nothing, your `config.txt` had no such line: add it with
   `echo 'dtoverlay=vc4-kms-v3d,noaudio' | sudo tee -a /boot/firmware/config.txt`.
   Then, rev A or a blank EEPROM only, load the overlay and hold GPIO 22–25
   (the DIO lines and reset) as inputs with pull-downs until a program claims
   them; a rev B EEPROM sets the same. The pull-down keeps the SX1255 out of
   reset (reset is active high). `tee -a` appends to the end of the file, the
   `[all]` section:
   ```sh
   printf 'dtoverlay=sx1255-hat\ngpio=22-25=ip,pd\n' | sudo tee -a /boot/firmware/config.txt
   awk 'length>=98' /boot/firmware/config.txt   # no output: no line too long
   ```
   The firmware drops what comes after 98 characters of a line: on one test
   bed a long comment swallowed the `dtoverlay=sx1255-hat` line after it
   (Pi 3/4 section, step 1).
   The overlay turns on SPI0 and I2S itself, so `dtparam=spi=on` and
   `dtparam=i2s=on` aren't needed. Remove `dtoverlay=genericstereoaudiocodec`
   if the M17 installer added it: it gives a generic card name and a second
   `spidev`. If you later fit or write an EEPROM, remove the two lines again
   (and the `.dtbo`), or the overlay is loaded twice.
4. **Reboot and check:**
   ```sh
   sudo reboot
   ```
   ```sh
   ls -l /dev/spidev*             # only: crw-rw---- 1 root spi ... /dev/spidev0.0
   ls -l /dev/gpiochip0           # crw-rw---- 1 root gpio ...
   grep SX1255 /proc/asound/cards # 1 [SX1255 ... on a Pi 4, 0 [SX1255 ... on a CM4 or Zero 2 W
   ```
   The card number doesn't matter to FerroSpot: m17-gateway finds the card
   itself. On a Pi 4 the headphone jack is card 0, so the shield is card 1.
   If a check fails:
   - **No `/dev/spidev0.0`, or no `SX1255` card:** the overlay didn't load.
     Check `ls /boot/firmware/overlays/sx1255-hat.dtbo`, that the lines of
     step 3 are in `config.txt` and not under a filter such as `[cm4]` (add
     `[all]` above them), and `sudo vclog -m | grep -i overlay` for an error.
   - **`/dev/spidev0.1` too:** another line turns on both chip selects, such
     as `dtparam=spi=on` or the installer's overlay. Remove it.
   - **An HDMI card is still listed:** `noaudio` is missing from the
     `vc4-kms-v3d` line.
   - **Both an EEPROM (step 1) and the `config.txt` lines:** remove the lines.
5. **Chip check** (optional): read the SX1255's version register `0x07`
   over SPI. It only reads; do it before FerroSpot runs, while nothing else
   uses the SPI device. `spi-pipe` is in Debian's `spi-tools`:
   ```sh
   sudo apt install -y spi-tools
   printf '\007\000' | sudo spi-pipe -d /dev/spidev0.0 -s 500000 -b 2 -n 1 | od -An -tx1
   ```
   The second number must be `11` (SX1255 version 1.1; #270 read `0x11` on
   all three test beds). `00` or `ff` means the chip doesn't answer: power
   off, check the shield sits on all 40 pins, and check the `gpio=` line
   (step 3) or the EEPROM (step 1), since a reset line held high also gives
   no answer. m17-gateway makes the same check at every start and refuses
   to run with any other version (`SX1255 unexpected chip version`).
6. **The account and the container's devices.** Use the dedicated account
   of the Pi 3/4 section (steps 4 to 7), but with the shield's groups
   instead of `dialout`: `spi` for the chip, `gpio` for its reset line and
   `audio` for the I/Q:
   ```sh
   sudo useradd --create-home --groups spi,gpio,audio --shell /bin/bash ferrospot
   sudo loginctl enable-linger ferrospot
   id ferrospot        # groups: ferrospot, spi, gpio, audio
   ```
   (For an existing account: `sudo usermod -aG spi,gpio,audio ferrospot`.)
   Unlike the MMDVM hats, this radio needs `gpio`; it gives the account
   every GPIO line, so keep the account to FerroSpot alone.
   `GroupAdd=keep-groups` passes the three groups into the container. Pass
   the devices with a quadlet drop-in, as `ferrospot` (`sudo -iu ferrospot`):
   ```sh
   mkdir -p ~/.config/containers/systemd/ferrospot.container.d
   cat > ~/.config/containers/systemd/ferrospot.container.d/20-sx1255.conf <<'CONF'
   [Container]
   AddDevice=/dev/spidev0.0:/dev/spidev0.0
   AddDevice=/dev/gpiochip0:/dev/gpiochip0
   AddDevice=/dev/snd:/dev/snd
   CONF
   ```
   **Optional, not yet tried on a Pi: the shield's ID EEPROM** (step 1).
   To let FerroSpot name the board (#751), add one more line to the
   `[Container]` section of that drop-in:
   ```ini
   Volume=/proc/device-tree:/run/device-tree:ro
   ```
   FerroSpot reads `hat/product`, `product_id`, `product_ver`, `vendor` and
   `uuid` there. The container needs the bind because Podman and Docker mask
   `/sys/firmware`, which `/proc/device-tree` links into. The bind is
   read-only, but it shows the container the host's whole device tree, not
   only `hat/`: the Pi's serial number (`serial-number`), its model and the
   kernel command line (`chosen/bootargs`) among the rest. All of it is
   world-readable on the host anyway, and FerroSpot reads only the five
   `hat/` files. The parent is bound rather than `hat/` because a board
   without an EEPROM has no `hat/`, and a missing bind source stops the
   container; `/proc/device-tree` exists on every Pi. With no EEPROM
   FerroSpot finds nothing and carries on. If the container doesn't start
   after you add the line, take it out again and say so on #751.
   With compose, uncomment the same three lines under `devices:` in
   `compose.example.yaml` (the `/proc/device-tree` line under `volumes:` is
   the same optional bind). Rootful Docker uses the numeric group IDs instead of
   `keep-groups` (`getent group spi gpio audio`). The shipped quadlet
   also passes `/dev/ttyAMA0`; it exists on these boards (Bluetooth uses
   it), and without `dialout` the container can't open it. Run
   `daemon-reload` and restart `ferrospot` after the change (step 7 above).
   Without one of the devices, the `m17-gateway` service idles and the log
   says which one is missing (`m17-gateway: cannot use /dev/spidev0.0, so
   the SX1255 radio stays off: ...`).
7. **The config:** `[modem] kind = "sx1255"` and `[m17] enabled = true`,
   from [`examples/sx1255.toml`](../examples/sx1255.toml). The example is
   **receive only** (#502): no `reflector` or `module`, `announce_links =
   false` and `duplex = false`. Keep it that way until #278 has run, because
   a reflector link transmits its traffic. The
   [quick start's step 4](quick-start-sx1255.md#4-install-ferrospot) has the same
   config ready to copy. What FerroSpot
   accepts on this radio: M17 only (`dmr.enabled` and `ysf.enabled` must be
   `false`), and both `rf.rx_frequency_hz` and `rf.tx_frequency_hz` within
   400 000 000 to 510 000 000 Hz, the chip's range, checked on top of the
   band plan of `[rf] region`. The README's *Configuration* table lists the
   radio's other keys. The [SX1255 quick start](quick-start-sx1255.md) walks
   through it.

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
- A USB modem that is unplugged and plugged back in while FerroSpot runs
  (#232).
