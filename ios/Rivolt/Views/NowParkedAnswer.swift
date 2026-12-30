import Foundation

/// Parked: the range leads, then what the battery lost since it parked (the parked graph's own figure, in percent: there is no figure in
/// miles; `since` is the graph's own span, so a truck parked for days says "in 24 h", never that a day's loss is the whole one), then the card's quiet line ("Full charge today 283 mi"). The same shape as the charging and the driving answers.
enum NowParkedAnswer {
    /// Before the graph's first answer: the range leads and the line for the change is there, empty, so nothing moves when it comes.
    static func waiting(range: String?, line: String?) -> NowAnswer { make(range: range, change: " ", since: nil, line: line) }

    static func make(range: String?, change: String?, since: String?, line: String?) -> NowAnswer {
        NowAnswer(label: "Range", big: range ?? "–", unit: nil, sub: change.map { [$0, since].compactMap { $0 }.joined(separator: " ") }, subQuiet: false, third: line, rangeUnderRing: false)
    }
}
