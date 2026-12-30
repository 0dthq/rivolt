import SwiftUI

/// A title and its control: on one line with the control at the end, or the control on a line of its own under the title when they don't fit.
/// One pair of views placed two ways, not two copies of them (`ViewThatFits`): a control keeps its state, and the sheet it has open, when its own
/// new label moves it to the other line. Exactly two views: the title, then the control.
struct ThemeTitleControlRow: Layout {
    var spacing = 2 * Theme.unit

    private struct Plan { let title, control, size: CGSize; let oneLine: Bool }

    private func plan(_ proposal: ProposedViewSize, _ subviews: Subviews) -> Plan {
        let title = subviews[0].sizeThatFits(.unspecified), control = subviews[1].sizeThatFits(.unspecified)
        let together = title.width + spacing + control.width
        let room = proposal.width ?? together
        if together <= room {
            return Plan(title: title, control: control, size: CGSize(width: room.isFinite ? room : together, height: max(title.height, control.height)), oneLine: true)
        }
        let line = ProposedViewSize(width: room, height: nil)
        let t = subviews[0].sizeThatFits(line), c = subviews[1].sizeThatFits(line)
        return Plan(title: t, control: c, size: CGSize(width: room, height: t.height + spacing + c.height), oneLine: false)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { plan(proposal, subviews).size }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let p = plan(ProposedViewSize(width: bounds.width, height: nil), subviews)
        if p.oneLine {
            subviews[0].place(at: CGPoint(x: bounds.minX, y: bounds.midY), anchor: .leading, proposal: ProposedViewSize(p.title))
            subviews[1].place(at: CGPoint(x: bounds.maxX, y: bounds.midY), anchor: .trailing, proposal: ProposedViewSize(p.control))
        } else {
            subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(p.title))
            subviews[1].place(at: CGPoint(x: bounds.minX, y: bounds.maxY), anchor: .bottomLeading, proposal: ProposedViewSize(p.control))
        }
    }
}
