// Checks when the low-battery notification fires (launcher/alert.swift). Sends nothing, shows nothing.
import Foundation
func openUI() {}
typealias R = (Int, Bool) // percent, charging
let cases: [(String, [R], [Int])] = [ // readings → the percents that notify
  ("counts down", [(50, false), (21, false), (20, false), (19, false), (11, false), (10, false), (9, false), (1, false)], [20, 10]),
  ("first reading already very low: one alert", [(7, false), (6, false)], [7]),
  ("wobbles around 20", [(20, false), (22, false), (20, false), (25, false), (19, false)], [20]),
  ("charging: none, then again after a charge", [(15, true), (15, false), (16, true), (16, false)], [15, 16]),
  ("recharged while the app was off", [(18, false), (90, false), (20, false)], [18, 20]),
  ("0 is not a real reading", [(0, false), (50, false)], []),
]
var fails = 0
for (name, readings, want) in cases {
  var warned: Int?, got: [Int] = []
  for (p, c) in readings {
    let r = LowBatteryRule.next(percent: p, charging: c, warned: warned)
    warned = r.warned
    if r.notify { got.append(p) }
  }
  if got != want { fails += 1; print("✗ \(name): notified at \(got), expected \(want)") }
}
print(fails == 0 ? "low battery: \(cases.count) cases ok" : "\(fails) failures")
exit(fails == 0 ? 0 : 1)
