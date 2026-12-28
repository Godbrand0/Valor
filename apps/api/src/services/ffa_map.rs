//! Where people land, and where health lies, on the free-for-all map.
//!
//! The map itself is the client's open-country op (`road-1` in
//! apps/web/src/engine/fps/campaign.ts): the trail, the farm, the town and the
//! port. The server never loads that geometry; it only needs a list of spots it
//! already knows are clear ground, so it can hand them out and check that a
//! pickup was taken by someone standing next to it.
//!
//! Every point here is checked against the real map by
//! apps/web/src/engine/fps/__tests__/ffaMap.test.ts, which parses THIS file: a
//! point inside a wall, a crate or the sea fails that test. If the map moves,
//! regenerate these rather than nudging them by hand.

/// Named drop zones, each with a handful of clear points a body can land on.
/// A player is dropped into a zone picked at random, so two, three or five
/// people can come down in the same place, or one alone.
pub const DROP_ZONES: &[(&str, &[(f32, f32)])] = &[
    ("TRAIL", &[(-13.4, 30.3), (-4.8, 25.0), (12.5, 40.3), (1.5, 40.0), (3.4, 33.8)]),
    ("OUTCROP", &[(-1.8, 3.6), (10.3, 7.0), (11.2, -3.8), (-0.2, -1.5), (-7.3, -4.7)]),
    ("FARMHOUSE LANE", &[(-29.3, 17.1), (-23.9, 11.8), (-31.0, 9.3), (-33.8, -0.4), (-26.1, 1.2)]),
    ("ROADBLOCK", &[(0.2, -34.4), (0.7, -14.8), (-11.7, -18.9), (-4.0, -31.6), (-9.8, -11.8)]),
    ("TREELINE", &[(2.3, -46.2), (6.1, -51.0), (0.7, -36.6), (8.3, -38.5), (16.0, -34.4)]),
    ("FARM", &[(44.3, -93.7), (44.3, -85.9), (53.7, -80.9), (52.8, -87.2), (50.4, -74.9)]),
    ("TOWN", &[(1.2, -171.8), (-8.6, -150.5), (-0.2, -150.3), (5.3, -168.0), (10.6, -170.5)]),
    ("TOWN NORTH", &[(-25.5, -223.5), (-18.3, -214.9), (-32.4, -201.5), (-47.2, -215.4), (-38.1, -201.8)]),
    ("TOWN EAST", &[(54.6, -183.9), (35.9, -198.1), (34.2, -208.5), (52.6, -199.7), (49.6, -204.3)]),
    ("PORT GATE", &[(93.2, -13.1), (91.3, -24.0), (87.5, -17.2), (102.1, -16.9), (100.9, -23.8)]),
    ("CONTAINERS", &[(133.0, -27.6), (152.6, -27.9), (145.3, -26.9), (140.8, -21.5), (144.9, -43.8)]),
    ("QUAY", &[(176.2, -13.9), (173.8, -18.6), (176.3, -7.1), (167.1, -16.6), (170.7, -0.1)]),
    ("WEST WOODS", &[(-70.7, -45.3), (-55.1, -43.6), (-59.7, -27.6), (-62.8, -39.2), (-74.4, -29.8)]),
    ("SOUTH MEADOW", &[(-37.9, 64.7), (-51.0, 64.1), (-46.1, 68.1), (-32.6, 80.8), (-54.7, 69.0)]),
    ("EAST MEADOW", &[(58.9, 65.1), (58.8, 57.7), (48.8, 57.3), (67.5, 51.5), (53.4, 51.4)]),
];

/// Clear ground spread across the whole map (some inside buildings, on the
/// ground floor). Health packs are laid on a random selection of these.
pub const HEALTH_SPOTS: &[(f32, f32)] = &[
    (-35.5, -205.6), (83.1, -227.8), (74.1, 41.2), (87.8, -58.6), (-51.6, -173.1), (-85.1, -239.0),
    (34.4, -237.5), (153.2, -197.8), (2.4, -212.4), (176.9, 6.7), (-83.5, -99.7), (-33.2, 64.7),
    (169.7, -86.7), (114.2, -43.4), (133.6, -23.0), (91.6, -128.0), (123.1, -200.0), (10.4, 83.8),
    (-42.7, -141.2), (63.4, -12.7), (150.3, -44.1), (152.9, -113.2), (-11.7, 7.5), (84.8, 16.3),
    (58.7, -110.5), (-85.8, -165.9), (92.9, 71.7), (-6.3, -243.2), (72.3, -193.8), (11.5, -40.6),
    (16.3, -151.6), (116.0, -240.0), (-66.8, -41.3), (32.4, -207.4), (-16.2, 34.8), (157.7, -148.7),
    (-67.8, -7.3), (14.5, -80.2), (2.6, -124.0), (107.2, 48.4), (89.9, -96.2), (-24.1, -22.0),
    (-20.7, -76.3), (-70.9, -195.4),
];

/// The playable box (the client's `F_BOUNDS`). Reported positions are clamped
/// into it, a little loose so a body against the edge is never yanked.
pub const BOUNDS: (f32, f32, f32, f32) = (-92.0, 184.0, -256.0, 96.0);

/// What the server needs to know about each gun to price a hit itself: base
/// damage per round (per pellet for a shotgun), rounds per minute, metres of
/// full damage, and pellets per shot. Mirrors GUN_CATALOG in
/// apps/web/src/engine/combat/GunStats.ts, and ffaMap.test.ts fails if the two
/// drift apart.
pub const GUNS: &[(&str, f32, f32, f32, u8)] = &[
    ("sidearm", 12.0, 180.0, 8.0, 1),
    ("smg", 9.0, 600.0, 7.0, 1),
    ("assault_rifle", 18.0, 360.0, 10.0, 1),
    ("marksman", 52.0, 90.0, 14.0, 1),
    ("legendary", 30.0, 480.0, 12.0, 1),
    ("ashfall_carbine", 26.0, 620.0, 13.0, 1),
    ("warden_repeater", 52.0, 300.0, 18.0, 1),
    ("rift_lance", 95.0, 150.0, 26.0, 1),
    ("seraph_lmg", 34.0, 780.0, 16.0, 1),
    ("ember_halo", 44.0, 600.0, 22.0, 1),
    ("vanguard_rifle", 24.0, 560.0, 12.0, 1),
    ("breacher", 15.0, 72.0, 5.0, 8),
    ("longhorn", 46.0, 120.0, 11.0, 1),
];

pub struct Gun {
    pub damage: f32,
    pub rpm: f32,
    pub range: f32,
    pub pellets: u8,
}

pub fn gun(id: &str) -> Option<Gun> {
    GUNS.iter().find(|g| g.0 == id).map(|g| Gun { damage: g.1, rpm: g.2, range: g.3, pellets: g.4 })
}
