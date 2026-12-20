// Generated from en.json by `npm run i18n` (tools/i18n-keys.ts). Do not edit.
export interface Messages {
  'activity.summary': { filtered: string | number; total: number; shown: number; folded: string | number; stations: number; hidden: number }
  'announce.call': { more: number; callsign: string | number; mode: string | number; target: string | number }
  'announce.callNoTarget': { more: number; callsign: string | number; mode: string | number }
  'auth.field.password': Record<never, never>
  'auth.field.passwordAgain': Record<never, never>
  'auth.field.passwordHint': { min: number }
  'auth.field.setupCode': Record<never, never>
  'auth.field.setupCodePlaceholder': Record<never, never>
  'auth.field.username': Record<never, never>
  'auth.field.usernameHint': Record<never, never>
  'auth.loading': Record<never, never>
  'auth.pageTitle': { title: string | number }
  'auth.setup.busy': Record<never, never>
  'auth.setup.intro': Record<never, never>
  'auth.setup.mismatch': Record<never, never>
  'auth.setup.submit': Record<never, never>
  'auth.setup.title': Record<never, never>
  'auth.setup.tooShort': { min: number }
  'auth.setup.where': Record<never, never>
  'auth.setup.whereHelp': { podman: string | number; docker: string | number; line: string | number }
  'auth.signIn.back': Record<never, never>
  'auth.signIn.busy': Record<never, never>
  'auth.signIn.expired': Record<never, never>
  'auth.signIn.forgot': Record<never, never>
  'auth.signIn.forgotHelp': { file: string | number }
  'auth.signIn.submit': Record<never, never>
  'auth.signIn.title': Record<never, never>
  'auth.unreachable.body': Record<never, never>
  'auth.unreachable.retry': Record<never, never>
  'auth.unreachable.title': Record<never, never>
  'config.errors.at': { column: string | number; line: string | number; problem: string | number }
  'config.errors.more': { first: string | number; rest: number }
  'dashboard.dmr.xlxModule': { module: string | number }
  'dashboard.gatewayReports': { gateway: string | number; action: string | number }
  'dashboard.heartbeat.modeCount': { count: string | number; mode: string | number }
  'dashboard.heartbeat.summary': { total: number; minutes: number; modes: string | number; short: number }
  'dashboard.lastHeard.kerchunksHidden': { hidden: number; threshold: string | number }
  'dashboard.modes.faults': { count: number }
  'dashboard.radio.essid': { id: string | number; network: string | number }
  'dashboard.radio.masters': { count: number }
  'dashboard.trx.fromNetwork': { mode: string | number }
  'dashboard.trx.fromRadio': { mode: string | number }
  'dashboard.ysf.failed': { reflector: string | number }
  'dashboard.ysf.linked': { reflector: string | number }
  'dashboard.ysf.linking': { reflector: string | number }
  'dashboard.ysf.over': { protocol: string | number }
  'dashboard.ysf.relinking': { reflector: string | number }
  'display.announce.hint': { seconds: string | number }
  'display.announce.label': Record<never, never>
  'display.announce.legend': Record<never, never>
  'format.ago.days': { n: string | number }
  'format.ago.hours': { n: string | number }
  'format.ago.minutes': { n: string | number }
  'format.ago.now': Record<never, never>
  'format.ago.seconds': { n: string | number }
  'format.ago.unknown': Record<never, never>
  'format.seconds': { s: string | number }
  'live.agoMinutes': { n: number }
  'live.agoSeconds': { n: number }
  'live.label': { state: string | number; known: string | number; ago: string | number }
  'live.skew': { dir: string | number; amount: string | number }
  'live.skewMinutes': { n: string | number }
  'live.staleDetail': { quiet: string | number; ago: string | number }
  'lookup.iconLabel': { site: string | number; call: string | number }
  'lookup.newTab': Record<never, never>
  'lookup.text': { site: string | number; newTab: string | number }
  'services.restarting': { count: number }
  'settings.api.failed': { status: string | number }
  'settings.api.fileBroken': Record<never, never>
  'settings.api.forbidden': Record<never, never>
  'settings.api.timeout': Record<never, never>
  'settings.api.unreachable': Record<never, never>
  'settings.api.unreadable': Record<never, never>
  'settings.apply.apply': Record<never, never>
  'settings.apply.applying': Record<never, never>
  'settings.apply.done': Record<never, never>
  'settings.apply.doneRestartFailed': { count: number }
  'settings.apply.doneRestarted': { services: string | number }
  'settings.apply.nowInstead': Record<never, never>
  'settings.apply.nowInterrupt': Record<never, never>
  'settings.apply.refused': Record<never, never>
  'settings.apply.stillBusy': { modes: string | number }
  'settings.apply.stopWaiting': Record<never, never>
  'settings.apply.waiting': Record<never, never>
  'settings.apply.waitingClose': Record<never, never>
  'settings.apply.waitingFor': { modes: string | number }
  'settings.apply.whenIdle': Record<never, never>
  'settings.check.atLeast': { min: string | number }
  'settings.check.atMost': { max: string | number }
  'settings.check.between': { min: string | number; max: string | number }
  'settings.check.number': Record<never, never>
  'settings.check.required': Record<never, never>
  'settings.check.wholeNumber': Record<never, never>
  'settings.check.withHint': { problem: string | number; hint: string | number }
  'settings.cwId.callsign': Record<never, never>
  'settings.cwId.callsignHelp': Record<never, never>
  'settings.cwId.enabled': Record<never, never>
  'settings.cwId.interval': Record<never, never>
  'settings.cwId.intro': Record<never, never>
  'settings.cwId.title': Record<never, never>
  'settings.elsewhere.item': { setting: string | number; problem: string | number }
  'settings.elsewhere.open': { page: string | number }
  'settings.elsewhere.title': Record<never, never>
  'settings.field.default': { value: string | number }
  'settings.field.none': Record<never, never>
  'settings.field.notSet': Record<never, never>
  'settings.field.off': Record<never, never>
  'settings.field.on': Record<never, never>
  'settings.field.reset': Record<never, never>
  'settings.field.slot': { n: string | number }
  'settings.field.undo': Record<never, never>
  'settings.field.was': { value: string | number }
  'settings.find.count': { count: number }
  'settings.find.label': Record<never, never>
  'settings.find.none': { query: string | number }
  'settings.hostfiles.dmrIds': Record<never, never>
  'settings.hostfiles.dmrIdsHelp': Record<never, never>
  'settings.hostfiles.dmrIdsTitle': Record<never, never>
  'settings.hostfiles.dmrIdsUrl': Record<never, never>
  'settings.hostfiles.talkgroups': Record<never, never>
  'settings.hostfiles.talkgroupsHelp': Record<never, never>
  'settings.hostfiles.talkgroupsTitle': Record<never, never>
  'settings.hostfiles.talkgroupsUrl': Record<never, never>
  'settings.leave.body': { count: number; pages: string | number }
  'settings.leave.discard': Record<never, never>
  'settings.leave.keep': Record<never, never>
  'settings.leave.review': Record<never, never>
  'settings.leave.title': Record<never, never>
  'settings.list.changed': { count: number }
  'settings.list.empty': Record<never, never>
  'settings.list.remove': { name: string | number }
  'settings.list.unnamed': { n: string | number }
  'settings.load.loading': Record<never, never>
  'settings.load.missing': Record<never, never>
  'settings.load.retry': Record<never, never>
  'settings.modes.beaconDuration': Record<never, never>
  'settings.modes.beaconInterval': Record<never, never>
  'settings.modes.beacons': Record<never, never>
  'settings.modes.beaconsHelp': Record<never, never>
  'settings.modes.beaconsNetwork': Record<never, never>
  'settings.modes.beaconsOff': Record<never, never>
  'settings.modes.beaconsTimed': Record<never, never>
  'settings.modes.colorCode': Record<never, never>
  'settings.modes.colorCodeHelp': Record<never, never>
  'settings.modes.dmr': Record<never, never>
  'settings.modes.dmrTitle': Record<never, never>
  'settings.modes.inactivity': Record<never, never>
  'settings.modes.inactivityHelp': Record<never, never>
  'settings.modes.revert': Record<never, never>
  'settings.modes.suffix': Record<never, never>
  'settings.modes.suffixHelp': Record<never, never>
  'settings.modes.wiresX': Record<never, never>
  'settings.modes.ysf': Record<never, never>
  'settings.modes.ysfOptions': Record<never, never>
  'settings.modes.ysfOptionsHelp': Record<never, never>
  'settings.modes.ysfTitle': Record<never, never>
  'settings.mqtt.caFile': Record<never, never>
  'settings.mqtt.caFileHelp': Record<never, never>
  'settings.mqtt.embedded': Record<never, never>
  'settings.mqtt.external': Record<never, never>
  'settings.mqtt.host': Record<never, never>
  'settings.mqtt.mode': Record<never, never>
  'settings.mqtt.modeHelp': Record<never, never>
  'settings.mqtt.password': Record<never, never>
  'settings.mqtt.port': Record<never, never>
  'settings.mqtt.tls': Record<never, never>
  'settings.mqtt.tlsHelp': Record<never, never>
  'settings.mqtt.tlsPort': Record<never, never>
  'settings.mqtt.topicPrefix': Record<never, never>
  'settings.mqtt.topicPrefixHelp': Record<never, never>
  'settings.mqtt.username': Record<never, never>
  'settings.nav': Record<never, never>
  'settings.networks.add': Record<never, never>
  'settings.networks.address': Record<never, never>
  'settings.networks.addressHelp': Record<never, never>
  'settings.networks.dmrIntro': Record<never, never>
  'settings.networks.dmrTitle': Record<never, never>
  'settings.networks.enabled': Record<never, never>
  'settings.networks.id': Record<never, never>
  'settings.networks.idHelp': Record<never, never>
  'settings.networks.location': Record<never, never>
  'settings.networks.name': Record<never, never>
  'settings.networks.nameHelp': Record<never, never>
  'settings.networks.options': Record<never, never>
  'settings.networks.optionsHelp': Record<never, never>
  'settings.networks.passPc': Record<never, never>
  'settings.networks.passTg': Record<never, never>
  'settings.networks.password': Record<never, never>
  'settings.networks.passwordHelp': Record<never, never>
  'settings.networks.port': Record<never, never>
  'settings.networks.rewriteNote': Record<never, never>
  'settings.networks.startup': Record<never, never>
  'settings.networks.startupHelp': Record<never, never>
  'settings.networks.ysfTitle': Record<never, never>
  'settings.page.advanced': Record<never, never>
  'settings.page.advancedSummary': Record<never, never>
  'settings.page.hostfiles': Record<never, never>
  'settings.page.hostfilesSummary': Record<never, never>
  'settings.page.modes': Record<never, never>
  'settings.page.modesSummary': Record<never, never>
  'settings.page.mqtt': Record<never, never>
  'settings.page.mqttSummary': Record<never, never>
  'settings.page.networks': Record<never, never>
  'settings.page.networksSummary': Record<never, never>
  'settings.page.profiles': Record<never, never>
  'settings.page.profilesSummary': Record<never, never>
  'settings.page.radio': Record<never, never>
  'settings.page.radioSummary': Record<never, never>
  'settings.page.screen': Record<never, never>
  'settings.page.screenSummary': Record<never, never>
  'settings.page.security': Record<never, never>
  'settings.page.securitySummary': Record<never, never>
  'settings.page.station': Record<never, never>
  'settings.page.stationSummary': Record<never, never>
  'settings.pick': Record<never, never>
  'settings.pickHelp': Record<never, never>
  'settings.radio.duplex': Record<never, never>
  'settings.radio.duplexHelp': Record<never, never>
  'settings.radio.frequencyTitle': Record<never, never>
  'settings.radio.itu1': Record<never, never>
  'settings.radio.itu2': Record<never, never>
  'settings.radio.itu3': Record<never, never>
  'settings.radio.modem': Record<never, never>
  'settings.radio.modemNull': Record<never, never>
  'settings.radio.modemSerial': Record<never, never>
  'settings.radio.modemTitle': Record<never, never>
  'settings.radio.offset': Record<never, never>
  'settings.radio.offsetCustom': Record<never, never>
  'settings.radio.offsetStandard': Record<never, never>
  'settings.radio.port': Record<never, never>
  'settings.radio.portHelp': Record<never, never>
  'settings.radio.region': Record<never, never>
  'settings.radio.regionHelp': Record<never, never>
  'settings.radio.rx': Record<never, never>
  'settings.radio.rxHelp': Record<never, never>
  'settings.radio.speed': Record<never, never>
  'settings.radio.tx': Record<never, never>
  'settings.radio.txHelp': Record<never, never>
  'settings.review.added': { value: string | number }
  'settings.review.busy': { modes: string | number }
  'settings.review.changed': { from: string | number; to: string | number }
  'settings.review.changesTitle': Record<never, never>
  'settings.review.checking': Record<never, never>
  'settings.review.close': Record<never, never>
  'settings.review.discard': Record<never, never>
  'settings.review.edit': Record<never, never>
  'settings.review.inList': { entry: string | number; setting: string | number }
  'settings.review.more': { count: number }
  'settings.review.noRestarts': Record<never, never>
  'settings.review.none': Record<never, never>
  'settings.review.open': Record<never, never>
  'settings.review.otherPage': Record<never, never>
  'settings.review.problems': { count: number }
  'settings.review.removed': Record<never, never>
  'settings.review.restartsModes': { count: number; services: string | number; modes: string | number }
  'settings.review.restartsNoModes': { services: string | number }
  'settings.review.restartsTitle': Record<never, never>
  'settings.review.secretChanged': Record<never, never>
  'settings.review.set': Record<never, never>
  'settings.review.summary': { count: number }
  'settings.review.summaryModes': { count: number; modes: string | number }
  'settings.review.summaryRestarts': { count: number; services: string | number }
  'settings.review.title': Record<never, never>
  'settings.review.wholeEntry': Record<never, never>
  'settings.secret.change': Record<never, never>
  'settings.secret.keep': Record<never, never>
  'settings.secret.notSet': Record<never, never>
  'settings.secret.pending': Record<never, never>
  'settings.secret.replacing': Record<never, never>
  'settings.secret.saved': Record<never, never>
  'settings.secret.show': Record<never, never>
  'settings.service.broker': Record<never, never>
  'settings.station.callsign': Record<never, never>
  'settings.station.callsignHelp': Record<never, never>
  'settings.station.description': Record<never, never>
  'settings.station.descriptionHelp': Record<never, never>
  'settings.station.dmrId': Record<never, never>
  'settings.station.dmrIdHelp': Record<never, never>
  'settings.station.height': Record<never, never>
  'settings.station.heightHelp': Record<never, never>
  'settings.station.identityTitle': Record<never, never>
  'settings.station.latitude': Record<never, never>
  'settings.station.latitudeHelp': Record<never, never>
  'settings.station.location': Record<never, never>
  'settings.station.locationHelp': Record<never, never>
  'settings.station.longitude': Record<never, never>
  'settings.station.longitudeHelp': Record<never, never>
  'settings.station.positionIntro': Record<never, never>
  'settings.station.positionTitle': Record<never, never>
  'settings.station.url': Record<never, never>
  'settings.station.urlHelp': Record<never, never>
  'settings.title': Record<never, never>
  'settings.unit.baud': Record<never, never>
  'settings.unit.deg': Record<never, never>
  'settings.unit.m': Record<never, never>
  'settings.unit.mhz': Record<never, never>
  'settings.unit.min': Record<never, never>
  'settings.unit.s': Record<never, never>
  'status.networkDown': { others: number; name: string | number; reason: string | number }
  'status.problems': { count: number }
  'status.reports': { status: string | number }
  'status.version': { version: string | number }
  'status.ysfLinked': { reflector: string | number }
}
