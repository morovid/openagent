extension Run: Identifiable {}

extension Event: Identifiable {
    public var id: Int { seq }
}
