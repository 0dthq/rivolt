// Every UI icon, one file per meaning in ./set (MingCute, Apache 2.0: set/LICENSE; "-on" is the selected or filled state, exported as ...SelectedIcon).
// A change of icon set changes those files only. Named re-exports, not a glob: each page's chunk carries just the icons it draws.
// The iPhone app names its icons after the same files (ios/Rivolt/Theme/AppIcon.swift); icons.test.ts holds the two together.
import type { CSSProperties, HTMLAttributes, SVGProps } from "react";

// The markup put into the page below is this folder's own files, built into the app: nothing a person or a server wrote. Pass no other string.

export { default as accountIcon } from "./set/account.svg?raw";
export { default as acknowledgementsIcon } from "./set/acknowledgements.svg?raw";
export { default as addIcon } from "./set/add.svg?raw";
export { default as arrowToIcon } from "./set/arrowTo.svg?raw";
export { default as backIcon } from "./set/back.svg?raw";
export { default as chargeSessionIcon } from "./set/chargeSession.svg?raw";
export { default as chargeSessionSelectedIcon } from "./set/chargeSession-on.svg?raw";
export { default as chargerPinIcon } from "./set/chargerPin.svg?raw";
export { default as chargerPinSelectedIcon } from "./set/chargerPin-on.svg?raw";
export { default as chargingIcon } from "./set/charging.svg?raw";
export { default as chargingSelectedIcon } from "./set/charging-on.svg?raw";
export { default as chargingNetworksIcon } from "./set/chargingNetworks.svg?raw";
export { default as chargingRatesIcon } from "./set/chargingRates.svg?raw";
export { default as checkboxMixedIcon } from "./set/checkboxMixed.svg?raw";
export { default as checkboxOffIcon } from "./set/checkboxOff.svg?raw";
export { default as checkboxOnIcon } from "./set/checkboxOn.svg?raw";
export { default as closeIcon } from "./set/close.svg?raw";
export { default as collapseIcon } from "./set/collapse.svg?raw";
export { default as connectionIcon } from "./set/connection.svg?raw";
export { default as dateIcon } from "./set/date.svg?raw";
export { default as deleteIcon } from "./set/delete.svg?raw";
export { default as deleteHistoryIcon } from "./set/deleteHistory.svg?raw";
export { default as devicesIcon } from "./set/devices.svg?raw";
export { default as doneIcon } from "./set/done.svg?raw";
export { default as driveSessionIcon } from "./set/driveSession.svg?raw";
export { default as elevationDownIcon } from "./set/elevationDown.svg?raw";
export { default as elevationUpIcon } from "./set/elevationUp.svg?raw";
export { default as emailIcon } from "./set/email.svg?raw";
export { default as expandIcon } from "./set/expand.svg?raw";
export { default as exportIcon } from "./set/export.svg?raw";
export { default as externalLinkIcon } from "./set/externalLink.svg?raw";
export { default as forwardIcon } from "./set/forward.svg?raw";
export { default as fullScreenIcon } from "./set/fullScreen.svg?raw";
export { default as hideKeyboardIcon } from "./set/hideKeyboard.svg?raw";
export { default as homeIcon } from "./set/home.svg?raw";
export { default as includedIcon } from "./set/included.svg?raw";
export { default as infoIcon } from "./set/info.svg?raw";
export { default as installAppIcon } from "./set/installApp.svg?raw";
export { default as layersIcon } from "./set/layers.svg?raw";
export { default as lockedIcon } from "./set/locked.svg?raw";
export { default as mapIcon } from "./set/map.svg?raw";
export { default as moveDownIcon } from "./set/moveDown.svg?raw";
export { default as moveStopIcon } from "./set/moveStop.svg?raw";
export { default as moveUpIcon } from "./set/moveUp.svg?raw";
export { default as multiDayIcon } from "./set/multiDay.svg?raw";
export { default as nextIcon } from "./set/next.svg?raw";
export { default as notifyIcon } from "./set/notify.svg?raw";
export { default as notifyOffIcon } from "./set/notifyOff.svg?raw";
export { default as notifyOnIcon } from "./set/notifyOn.svg?raw";
export { default as offPeakIcon } from "./set/offPeak.svg?raw";
export { default as onTheWayIcon } from "./set/onTheWay.svg?raw";
export { default as passkeyIcon } from "./set/passkey.svg?raw";
export { default as paymentIcon } from "./set/payment.svg?raw";
export { default as phoneAppIcon } from "./set/phoneApp.svg?raw";
export { default as pickerMenuIcon } from "./set/pickerMenu.svg?raw";
export { default as placeIcon } from "./set/place.svg?raw";
export { default as plannerDefaultsIcon } from "./set/plannerDefaults.svg?raw";
export { default as pluggedInIcon } from "./set/pluggedIn.svg?raw";
export { default as previousIcon } from "./set/previous.svg?raw";
export { default as privacyIcon } from "./set/privacy.svg?raw";
export { default as proIcon } from "./set/pro.svg?raw";
export { default as r2MonthIcon } from "./set/r2Month.svg?raw";
export { default as radarIcon } from "./set/radar.svg?raw";
export { default as rainIcon } from "./set/rain.svg?raw";
export { default as recapsIcon } from "./set/recaps.svg?raw";
export { default as receiptsIcon } from "./set/receipts.svg?raw";
export { default as recenterIcon } from "./set/recenter.svg?raw";
export { default as removeIcon } from "./set/remove.svg?raw";
export { default as roadTripIcon } from "./set/roadTrip.svg?raw";
export { default as ruleOpenIcon } from "./set/ruleOpen.svg?raw";
export { default as savedIcon } from "./set/saved.svg?raw";
export { default as savedSelectedIcon } from "./set/saved-on.svg?raw";
export { default as selectedIcon } from "./set/selected.svg?raw";
export { default as signInKeyIcon } from "./set/signInKey.svg?raw";
export { default as signOutIcon } from "./set/signOut.svg?raw";
export { default as skyIcon } from "./set/sky.svg?raw";
export { default as skyClearIcon } from "./set/skyClear.svg?raw";
export { default as skyDrizzleIcon } from "./set/skyDrizzle.svg?raw";
export { default as skyFogIcon } from "./set/skyFog.svg?raw";
export { default as skyNightClearIcon } from "./set/skyNightClear.svg?raw";
export { default as skyPartlyIcon } from "./set/skyPartly.svg?raw";
export { default as skyRainIcon } from "./set/skyRain.svg?raw";
export { default as skySnowIcon } from "./set/skySnow.svg?raw";
export { default as skyStormIcon } from "./set/skyStorm.svg?raw";
export { default as sleepIcon } from "./set/sleep.svg?raw";
export { default as snowIcon } from "./set/snow.svg?raw";
export { default as supportIcon } from "./set/support.svg?raw";
export { default as swapEndsIcon } from "./set/swapEnds.svg?raw";
export { default as tabActivityIcon } from "./set/tabActivity.svg?raw";
export { default as tabActivitySelectedIcon } from "./set/tabActivity-on.svg?raw";
export { default as tabMoneyIcon } from "./set/tabMoney.svg?raw";
export { default as tabMoneySelectedIcon } from "./set/tabMoney-on.svg?raw";
export { default as tabNowIcon } from "./set/tabNow.svg?raw";
export { default as tabNowSelectedIcon } from "./set/tabNow-on.svg?raw";
export { default as tabPlanIcon } from "./set/tabPlan.svg?raw";
export { default as tabPlanSelectedIcon } from "./set/tabPlan-on.svg?raw";
export { default as tabVehicleIcon } from "./set/tabVehicle.svg?raw";
export { default as tabVehicleSelectedIcon } from "./set/tabVehicle-on.svg?raw";
export { default as temperatureIcon } from "./set/temperature.svg?raw";
export { default as termsIcon } from "./set/terms.svg?raw";
export { default as themeAutoIcon } from "./set/themeAuto.svg?raw";
export { default as themeDarkIcon } from "./set/themeDark.svg?raw";
export { default as themeLightIcon } from "./set/themeLight.svg?raw";
export { default as timeIcon } from "./set/time.svg?raw";
export { default as trendDownIcon } from "./set/trendDown.svg?raw";
export { default as trendUpIcon } from "./set/trendUp.svg?raw";
export { default as unitsIcon } from "./set/units.svg?raw";
export { default as vehicleIcon } from "./set/vehicle.svg?raw";
export { default as vehicleChargingIcon } from "./set/vehicleCharging.svg?raw";
export { default as vehicleProfileIcon } from "./set/vehicleProfile.svg?raw";
export { default as vehicleSwitchIcon } from "./set/vehicleSwitch.svg?raw";
export { default as warningIcon } from "./set/warning.svg?raw";
export { default as weatherIcon } from "./set/weather.svg?raw";
export { default as windIcon } from "./set/wind.svg?raw";

// The file's markup at a size: for HTML the app builds by hand (map markers). Decorative: the element around it carries the name.
export function iconSvg(svg: string, size: number | string = "1em"): string {
  // Trimmed: the file's last newline would be a space beside the icon, in the text's line and in what a test or a copy reads.
  return svg.trim().replace("<svg ", `<svg width="${size}" height="${size}" aria-hidden="true" focusable="false" `);
}

// The shapes without the <svg> around them, on the files' 24-unit grid: to draw an icon inside another drawing, in the colour
// the group around them gives (the files' own fill="currentColor" would win over it).
export const iconShapes = (svg: string): string => svg.slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>")).replaceAll(' fill="currentColor"', "");

// An icon in the text's colour, 1em unless a size is given. Hidden from screen readers unless it has a label.
export function Icon({ svg, size = "1em", label, className = "", style, ...rest }: { svg: string; size?: number | string; label?: string } & HTMLAttributes<HTMLSpanElement>) {
  const box: CSSProperties = { width: size, height: size, ...style };
  return (
    <span
      {...rest}
      className={`ui-icon ${className}`}
      style={box}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      // eslint-disable-next-line no-restricted-syntax -- a bundled icon file (above)
      dangerouslySetInnerHTML={{ __html: iconSvg(svg, "100%") }}
    />
  );
}

// An icon's shapes inside a drawing, placed and coloured by the group around them.
export function IconShapes({ svg, ...rest }: { svg: string } & SVGProps<SVGGElement>) {
  // eslint-disable-next-line no-restricted-syntax -- a bundled icon file (above)
  return <g {...rest} dangerouslySetInnerHTML={{ __html: iconShapes(svg) }} />;
}
