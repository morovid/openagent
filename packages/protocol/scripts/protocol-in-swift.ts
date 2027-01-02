import * as protocol from "../src/index.ts";
import { swiftTypes } from "./swift-types.ts";

export const swiftFile = new URL("../../app/Sources/OpenAgentCore/Protocol.swift", import.meta.url);

export function protocolInSwift(): string {
  return swiftTypes(protocol, [
    protocol.CreateRun,
    protocol.Answer,
    protocol.SiteDecision,
    protocol.OpenPage,
    protocol.BrowserAction,
    protocol.BrowserInput,
    protocol.BrowserInputs,
    protocol.BrowserControl,
  ]);
}
