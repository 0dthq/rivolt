// A station's network as a driver reads it, from the chargers archive's `network` field (NREL ev_network). The server says the same
// (internal/dcfcrates ArchiveNetworkName); the map reads the tiles itself, so it needs its own copy. Both pass
// internal/dcfcrates/testdata/archive_networks.json.

// Only what the rules below would spell differently.
const NAMES: Record<string, string> = {
  "ChargePoint Network": "ChargePoint",
  "eVgo Network": "EVgo",
  Tesla: "Tesla Supercharger",
  FLO: "Flo",
  RIVIAN_ADVENTURE: "Rivian Adventure Network",
  "7CHARGE": "7Charge",
  ABM: "ABM",
  AMPUP: "AmpUp",
  BP_PULSE: "bp pulse",
  CHARGELAB: "ChargeLab",
  CHARGENET: "ChargeNet",
  CHARGESMART_EV: "ChargeSmart EV",
  ENVIROSPARK: "EnviroSpark",
  EVBOLT: "EVbolt",
  EVCHRON: "EVchron",
  EVCS: "EVCS",
  EVGATEWAY: "EVgateway",
  EVMATCH: "EVmatch",
  EVPASSPORT: "EVPassport",
  EVPOWER: "EV Power",
  EVRANGE: "EV Range",
  EVXY: "EVXY",
  EZVOLTZ: "EzVoltz",
  FCN: "FCN",
  FPLEV: "FPL EVolution",
  FRANCIS: "Francis Energy",
  ITSELECTRIC: "itselectric",
  KWEV: "KWEV",
  MERCEDES_BENZ: "Mercedes-Benz",
  OBE_POWER: "OBE Power",
  ONPOINT_EV_SOLUTIONS: "OnPoint EV Solutions",
  PISOEV_CHARGING: "PisoEV Charging",
  POWERCHARGE: "PowerCharge",
  POWERFLEX: "PowerFlex",
  POWERPORT_EVC: "Powerport EVC",
  POWERPUMP: "PowerPump",
  POWERUP: "PowerUp",
  RACETRAC: "RaceTrac",
  SWTCH: "SWTCH",
  SYNERGEV: "SynergEV",
  TURNONGREEN: "TurnOnGreen",
  US_SUPERCHARGE: "US Supercharge",
};

export function archiveNetworkName(value: string | null | undefined): string {
  const code = (value ?? "").trim();
  if (!code) return "";
  if (Object.prototype.hasOwnProperty.call(NAMES, code)) return NAMES[code];
  if (code !== code.toUpperCase()) return code; // already words: "Tesla Destination"
  return code
    .toLowerCase()
    .split(/[_-]+/)
    .filter(Boolean)
    .map((w) => (w === "ev" ? "EV" : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}
