import type { Fixtures, PlaywrightTestArgs, PlaywrightTestOptions, PlaywrightWorkerArgs, PlaywrightWorkerOptions, TestType, expect as pwExpect } from "@playwright/test";

/** `retain-on-failure` (default): keep failed tests only. `on`: keep all. `off`: no recording. Env: `LOOKHERE_RECORD`. */
export type LookHereMode = "retain-on-failure" | "on" | "off";
export type LookHereFixtures = { lookhere: LookHereMode };

/** Playwright `test` that records each page with LookHere and keeps the failed tests. */
export declare const test: TestType<PlaywrightTestArgs & PlaywrightTestOptions & LookHereFixtures, PlaywrightWorkerArgs & PlaywrightWorkerOptions>;
export declare const expect: typeof pwExpect;
/** For your own fixtures file: `export const test = base.extend(lookhereFixtures)`. */
export declare const lookhereFixtures: Fixtures<LookHereFixtures, object, PlaywrightTestArgs & PlaywrightTestOptions, PlaywrightWorkerArgs & PlaywrightWorkerOptions>;
