//! What an API key may do (#183, decision 33): the scopes and presets of
//! `docs/auth.md`. A test keeps this list and that page's table in step.
#![cfg_attr(
    not(test),
    expect(dead_code, reason = "the bearer check (#183 part A2) uses them")
)]

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use super::Role;

/// One row per scope, in the order of `docs/auth.md`: the enum, the list
/// and the names can't drift apart.
macro_rules! scopes {
    ($($variant:ident => $name:literal,)*) => {
        /// One permission, `area:action`.
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum Scope {
            $($variant,)*
        }

        impl Scope {
            /// Every scope.
            pub const ALL: &[Self] = &[$(Self::$variant,)*];

            /// The name in the API, the key file and the docs.
            pub const fn name(self) -> &'static str {
                match self {
                    $(Self::$variant => $name,)*
                }
            }
        }
    };
}

scopes! {
    MetricsRead => "metrics:read",
    StatusRead => "status:read",
    ActivityRead => "activity:read",
    LogsRead => "logs:read",
    ConfigRead => "config:read",
    ConfigStationWrite => "config.station:write",
    ConfigRadioWrite => "config.radio:write",
    ConfigModesWrite => "config.modes:write",
    ConfigNetworksWrite => "config.networks:write",
    ConfigMqttWrite => "config.mqtt:write",
    ConfigDisplayWrite => "config.display:write",
    RfBandOverride => "rf:band_override",
    ServicesRestart => "services:restart",
    ModesControl => "modes:control",
    LinksControl => "links:control",
    HostfilesRefresh => "hostfiles:refresh",
    BackupCreate => "backup:create",
    BackupRestore => "backup:restore",
    FirmwareFlash => "firmware:flash",
    SystemUpdate => "system:update",
    AuthManage => "auth:manage",
}

use Scope::{
    ActivityRead, AuthManage, BackupRestore, ConfigDisplayWrite, ConfigModesWrite, ConfigMqttWrite,
    ConfigNetworksWrite, ConfigRadioWrite, ConfigRead, ConfigStationWrite, FirmwareFlash,
    HostfilesRefresh, LinksControl, LogsRead, ModesControl, RfBandOverride, ServicesRestart,
    StatusRead, SystemUpdate,
};

impl Scope {
    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|s| s.name() == name)
    }

    /// The ⚠ scopes: in no preset but Admin.
    pub const fn dangerous(self) -> bool {
        matches!(
            self,
            RfBandOverride | BackupRestore | FirmwareFlash | SystemUpdate | AuthManage
        )
    }

    const fn bit(self) -> u32 {
        1 << self as u32
    }
}

/// A set of scopes. In JSON, the list of their names; a name this version
/// doesn't know is dropped, so a key file from a newer version grants less,
/// never more.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScopeSet(u32);

impl ScopeSet {
    pub const EMPTY: Self = Self(0);

    pub const fn of(scopes: &[Scope]) -> Self {
        let mut bits = 0;
        let mut i = 0;
        while i < scopes.len() {
            bits |= scopes[i].bit();
            i += 1;
        }
        Self(bits)
    }

    pub const fn all() -> Self {
        Self::of(Scope::ALL)
    }

    pub const fn contains(self, scope: Scope) -> bool {
        self.0 & scope.bit() != 0
    }

    #[must_use]
    pub const fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    #[must_use]
    pub const fn intersection(self, other: Self) -> Self {
        Self(self.0 & other.0)
    }

    pub const fn is_empty(self) -> bool {
        self.0 == 0
    }

    pub const fn is_subset(self, of: Self) -> bool {
        self.0 & !of.0 == 0
    }

    pub fn iter(self) -> impl Iterator<Item = Scope> {
        Scope::ALL
            .iter()
            .copied()
            .filter(move |s| self.contains(*s))
    }
}

impl Serialize for ScopeSet {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_seq(self.iter().map(Scope::name))
    }
}

impl<'de> Deserialize<'de> for ScopeSet {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let names = Vec::<String>::deserialize(d)?;
        Ok(names
            .iter()
            .filter_map(|n| Scope::parse(n))
            .fold(Self::EMPTY, |set, s| set.union(Self::of(&[s]))))
    }
}

/// The starting points for a key (and, later, an account's role).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Preset {
    Viewer,
    Monitor,
    Operator,
    Editor,
    Admin,
}

impl Preset {
    pub const ALL: [Self; 5] = [
        Self::Viewer,
        Self::Monitor,
        Self::Operator,
        Self::Editor,
        Self::Admin,
    ];

    pub const fn scopes(self) -> ScopeSet {
        match self {
            Self::Viewer => ScopeSet::of(&[StatusRead, ActivityRead]),
            Self::Monitor => Self::Viewer.scopes().union(ScopeSet::of(&[LogsRead])),
            Self::Operator => Self::Monitor.scopes().union(ScopeSet::of(&[
                ServicesRestart,
                ModesControl,
                LinksControl,
                HostfilesRefresh,
            ])),
            Self::Editor => Self::Operator.scopes().union(ScopeSet::of(&[
                ConfigRead,
                ConfigStationWrite,
                ConfigRadioWrite,
                ConfigModesWrite,
                ConfigNetworksWrite,
                ConfigMqttWrite,
                ConfigDisplayWrite,
            ])),
            Self::Admin => ScopeSet::all(),
        }
    }
}

impl Role {
    /// What an account with this role may do, and so the most a key it
    /// made can do.
    pub const fn scopes(self) -> ScopeSet {
        match self {
            Self::Admin => Preset::Admin.scopes(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_unique_and_round_trip() {
        for (i, scope) in Scope::ALL.iter().copied().enumerate() {
            assert_eq!(scope as usize, i, "ALL is in declaration order");
            assert_eq!(Scope::parse(scope.name()), Some(scope));
            assert!(ScopeSet::all().contains(scope));
        }
        assert_eq!(Scope::parse("status:write"), None);
        assert_eq!(Scope::parse("STATUS:READ"), None);
        assert_eq!(ScopeSet::all().iter().count(), Scope::ALL.len());
    }

    #[test]
    fn only_the_admin_preset_holds_a_dangerous_scope() {
        let dangerous: Vec<_> = Scope::ALL
            .iter()
            .copied()
            .filter(|s| s.dangerous())
            .collect();
        assert_eq!(dangerous.len(), 5);
        for preset in Preset::ALL {
            let has = dangerous.iter().any(|s| preset.scopes().contains(*s));
            assert_eq!(has, preset == Preset::Admin, "{preset:?}");
        }
        assert_eq!(Role::Admin.scopes(), ScopeSet::all());
    }

    #[test]
    fn each_preset_adds_to_the_one_before() {
        let sizes: Vec<_> = Preset::ALL
            .iter()
            .map(|p| p.scopes().iter().count())
            .collect();
        assert_eq!(sizes, [2, 3, 7, 14, 21]);
        for pair in Preset::ALL.windows(2) {
            assert!(pair[0].scopes().is_subset(pair[1].scopes()), "{pair:?}");
            assert!(!pair[1].scopes().is_subset(pair[0].scopes()), "{pair:?}");
        }
        // Editor: every settings scope, and nothing an Operator can't do
        // besides settings. No preset but Admin reads metrics or backups.
        let editor = Preset::Editor.scopes();
        assert!(!editor.contains(Scope::MetricsRead) && !editor.contains(Scope::BackupCreate));
        let viewer = Preset::Viewer.scopes();
        assert_eq!(
            viewer.intersection(ScopeSet::of(&[StatusRead, LogsRead])),
            ScopeSet::of(&[StatusRead])
        );
        assert!(ScopeSet::EMPTY.is_empty() && !viewer.is_empty());
    }

    #[test]
    fn a_set_is_a_list_of_names_and_unknown_names_grant_nothing() {
        let json = serde_json::to_string(&Preset::Monitor.scopes()).unwrap();
        assert_eq!(json, r#"["status:read","activity:read","logs:read"]"#);
        let set: ScopeSet =
            serde_json::from_str(r#"["logs:read","later:scope","logs:read"]"#).unwrap();
        assert_eq!(set, ScopeSet::of(&[LogsRead]));
        assert!(serde_json::from_str::<ScopeSet>(r#""logs:read""#).is_err());
        assert_eq!(serde_json::to_string(&Preset::Admin).unwrap(), r#""admin""#);
    }

    /// `docs/auth.md` lists every scope, and marks the same ones ⚠.
    #[test]
    fn the_docs_list_the_same_scopes() {
        let docs = include_str!("../../../../docs/auth.md");
        for scope in Scope::ALL.iter().copied() {
            let name = scope.name();
            let plain = docs.contains(&format!("\n| `{name}` |"));
            let warned = docs.contains(&format!("\n| ⚠ `{name}` |"));
            assert_eq!(
                (plain, warned),
                (!scope.dangerous(), scope.dangerous()),
                "{name}"
            );
        }
    }
}
