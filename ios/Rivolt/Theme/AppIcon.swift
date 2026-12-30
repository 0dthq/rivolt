import SwiftUI
import UIKit

/// Every UI icon, one case per meaning. The drawings are web/src/icons/set/<case>.svg (`-on`: the selected state), built into
/// Icons.xcassets by ios/design/generate_icons.py, so a change of icon set changes only those files. No SF Symbols.
enum AppIcon: String, CaseIterable {
    case account
    case acknowledgements
    case add
    case arrowTo
    case back
    case chargeSession
    case chargerPin
    case charging
    case chargingNetworks
    case chargingRates
    case checkboxMixed
    case checkboxOff
    case checkboxOn
    case close
    case collapse
    case connection
    case date
    case delete
    case deleteHistory
    case devices
    case done
    case driveSession
    case elevationDown
    case elevationUp
    case email
    case expand
    case `export`
    case externalLink
    case forward
    case fullScreen
    case hideKeyboard
    case home
    case included
    case info
    case installApp
    case layers
    case locked
    case map
    case moveDown
    case moveStop
    case moveUp
    case multiDay
    case next
    case notify
    case notifyOff
    case notifyOn
    case offPeak
    case onTheWay
    case passkey
    case payment
    case phoneApp
    case pickerMenu
    case place
    case plannerDefaults
    case pluggedIn
    case previous
    case privacy
    case pro
    case r2Month
    case radar
    case rain
    case recaps
    case receipts
    case recenter
    case remove
    case roadTrip
    case ruleOpen
    case saved
    case selected
    case signInKey
    case signOut
    case sky
    case skyClear
    case skyDrizzle
    case skyFog
    case skyNightClear
    case skyPartly
    case skyRain
    case skySnow
    case skyStorm
    case sleep
    case snow
    case support
    case swapEnds
    case tabActivity
    case tabMoney
    case tabNow
    case tabPlan
    case tabVehicle
    case temperature
    case terms
    case themeAuto
    case themeDark
    case themeLight
    case time
    case trendDown
    case trendUp
    case units
    case vehicle
    case vehicleCharging
    case vehicleProfile
    case vehicleSwitch
    case warning
    case weather
    case wind

    /// The meanings drawn differently when selected.
    var hasOn: Bool {
        switch self {
        case .chargeSession, .chargerPin, .charging, .saved, .tabActivity, .tabMoney, .tabNow, .tabPlan, .tabVehicle: return true
        default: return false
        }
    }

    func assetName(on: Bool = false) -> String { "Icons/\(rawValue)\(on && hasOn ? "-on" : "")" }

    /// For UIKit drawing (map pins): the icon in one colour, to draw into a rectangle of any size.
    func uiImage(on: Bool = false, tint: UIColor) -> UIImage? {
        UIImage(named: assetName(on: on))?.withTintColor(tint, renderingMode: .alwaysOriginal)
    }
}

/// An icon, in the foreground style: a symbol, so it sits and scales as text does. `size` is the side of the set's square
/// box in points (the box has its own margin, so about 1.2 times the point size of the text beside it), growing with Dynamic
/// Type as the text in `relativeTo` does (nil: a set size, for marks on round buttons and maps that do not grow).
/// Decorative: a button that is only an icon needs its own accessibility label.
struct AppIconView: View {
    private let icon: AppIcon
    private let on: Bool
    private let size: CGFloat
    private let fixed: Bool
    @ScaledMetric private var scaled: CGFloat

    /// The box's side per point of font size (ios/design/generate_icons.py, BOX / 100).
    static let boxPerPoint: CGFloat = 1.06

    init(_ icon: AppIcon, size: CGFloat = 20, relativeTo style: Font.TextStyle? = .body, on: Bool = false) {
        self.icon = icon
        self.on = on
        self.size = size
        fixed = style == nil
        _scaled = ScaledMetric(wrappedValue: size, relativeTo: style ?? .body)
    }

    var body: some View {
        let side = fixed ? size : scaled
        Image(decorative: icon.assetName(on: on))
            .font(.system(size: side / Self.boxPerPoint))
            .frame(width: side, height: side)
    }
}

extension AppIcon {
    /// The icon inside a line of text: it takes the line's size and colour, and VoiceOver skips it.
    var inText: Text { Text(Image(decorative: assetName())) }
}
