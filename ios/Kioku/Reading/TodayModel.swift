import Foundation

typealias TodayModel = RemoteResource<TodayData, TodayData>

extension RemoteResource where Value == TodayData, Output == TodayData {
    convenience init(reader: any KiokuReader) {
        self.init(reader: reader, endpoint: .today, transform: { $0 })
    }
}
