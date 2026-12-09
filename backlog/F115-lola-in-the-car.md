# F115 — Lola in the car: agent calls through CarPlay

**Status:** In Progress (in the phone app: the CallKit companion in 1.0.6, Siri "Ask Lola", a CarPlay screen in TestFlight; left: step 2, the `driving` state in AI Maestro)
**Type:** Feature
**Created:** 2026-11-13

## Description

The operator talks with an agent (Lola first) while driving, through the car's speakers, microphone and steering-wheel buttons. The car connects through the phone app with CarPlay.

CarPlay does not accept a general assistant app with its own screen. Apple allows only some app categories (audio, communication/VoIP, navigation, EV charging, parking, quick food ordering), and Siri is the only voice assistant. So the plan uses the categories that fit:

1. **The companion runs inside an outgoing CallKit call.** The operator starts the voice companion (from the phone or the car), and it runs as a VoIP call through CallKit, because that is the only way CarPlay carries live two-way voice for a third-party app. The audio uses the car, and the steering-wheel button ends it. No CarPlay screen is needed for this step. Scope (operator, 2026-11-13): the companion only; not agent calls ringing the car, not meetings. So no PushKit, no VoIP pushes and no APNs key on any host.
2. **The phone is an ADP device with no screen while driving.** In the car, the phone app tells the controller that it has `speak` and `listen` but no display, plus a `driving` state. The agent then keeps answers short and does not send pages or long text.
3. **Later: a CarPlay communication template** with a few fixed actions ("Call Lola", "Read my updates"), if Apple approves the entitlement.

Only the operator starts it. Agents ringing the operator in the car is out of scope.

## Why It's Needed

- The operator spends time in the car, and today the agents cannot reach them there except by a notification nobody should read while driving.
- Voice is the right interface while driving. The phone app already has calls and companion mode, so this is mostly about the path into the car.

## Business Case

- An agent that rides with you is a strong, simple demo of "agents everywhere" (dashboard, phone, kiosk, meeting room, car), all on one protocol (ADP).
- Step 1 (CallKit) also improves calls outside the car: lock-screen answer, Bluetooth headsets, normal call audio with echo cancellation.

## Implementation Plan

- **Owner:** the phone app (`ai-maestro-app`, Expo / React Native, iOS first). AI Maestro changes are small.
- **Step 1:** the companion inside an outgoing CallKit call, in a small native Expo module (the app team's plan, 2026-11-13). Audio goes through the CallKit audio session (voiceChat mode). Apple does not allow CallKit in apps sold in China: leave that storefront or switch CallKit off there.
- **Step 2 (S):** the app reports a `driving` state to the controller (CarPlay connected), and the device's capabilities change to voice only. AI Maestro passes the state to the agent's prompt so it answers short and does not send canvases.
- **Step 3 (M, later):** CarPlay communication entitlement and template. Apple must approve the entitlement.
- **Risks:**
  - Apple checks VoIP push closely: every VoIP push must show a call at once, or iOS stops delivering them.
  - Road noise: rely on the CallKit voice-processing audio session, not our own echo canceller.
  - Safety: voice only, short answers, nothing to read on the car's screen.
  - Android Auto is a separate track (its calling and messaging templates); not in scope now.
- **Open questions:** Which agents can call the operator while driving (only Lola, or anyone allowed by F103)? Should calls during driving go only to the cerebellum (F100) for fast answers?

## Research: car data Lola can use (2026-11-13, research only)

CarPlay passes no vehicle data to apps (no speed, fuel or odometer); it only puts an app's screen and audio in the car. CarPlay Ultra draws the car's gauges itself and does not give them to apps either. Data for Lola comes from four places:

1. **The phone itself (any car, no hardware).** Trip: GPS position, speed, heading, start and stop, route, distance, duration, where it parked. Driving state: CarPlay connected, the car's Bluetooth name (which car), motion "driving". For requests: ETA and traffic to a destination (a maps service, or the destination from the calendar), nearby fuel, charging and parking, weather on the route.
2. **Android Auto (Android phones only).** The Car Hardware APIs give speed, fuel or battery level, low fuel, range, odometer and model, with the user's permission; what a car reports depends on its maker. An iPhone has no equivalent.
3. **The car maker's cloud (connected car).** Tesla, Ford, GM, Mercedes, Hyundai/Kia, Volvo and others, directly or through an aggregator such as Smartcar: location, odometer, fuel or battery, range, tire pressure, locked or not, charging; on some brands lock/unlock and charging commands. Works when parked; data can be minutes old; coverage depends on brand and country; usually needs the maker's connected-services plan and the owner's sign-in.
4. **An OBD-II reader in the diagnostic port (about USD 30-100).** Live speed, RPM, coolant temperature, fuel level on many cars, 12 V battery voltage, and fault codes (why the check-engine light is on, which Lola can explain). An iPhone needs a Bluetooth LE reader; only while the car is on; signals vary by car.

| Use | Best source |
|---|---|
| Trip log, ETA, "running late" messages, where I parked | Phone (1) |
| Range, fuel, locked, tire pressure, also when parked | Maker's cloud (3) |
| "What is this warning light?", battery health | OBD-II reader (4) |
| Live speed and fuel while driving, on an iPhone | OBD-II reader (4) |

Privacy: a trip log is a location history. Keep it on the operator's own hosts and visible only to the operator.

Next step when this becomes work: check what the operator's own car offers through its maker's cloud (3).

Sources: [Apple Developer Forums: CarPlay and odometer](https://developer.apple.com/forums/thread/690092), [Smartcar: CarPlay/Android Auto vs a car API](https://smartcar.com/blog/apple-carplay-android-auto-vs-car-api), [Android Car Hardware APIs](https://developer.android.com/training/cars/apps/library/car-hardware-api), [Smartcar Vehicles API](https://smartcar.com/docs/api-reference/vehicles-api-intro), [Smartcar signals](https://smartcar.com/docs/api-reference/signals/schema).
