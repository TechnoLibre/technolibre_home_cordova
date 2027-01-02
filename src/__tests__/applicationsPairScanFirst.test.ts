// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the page on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<div class="heading-stub"/>`;
    }
    return { HeadingComponent };
});
vi.mock("../services/pairing/deviceFacts", () => ({
    getDeviceFacts: vi.fn(async () => ({ phoneModel: "Test phone", appVersion: "", hardwareId: "" })),
}));
vi.mock("../plugins/qrScanPlugin", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../plugins/qrScanPlugin")>()),
    scanQrCode: vi.fn(),
    openQrScanSettings: vi.fn(async () => {}),
}));

import { mount } from "@odoo/owl";
import { ApplicationsPairComponent } from "../components/applications/pair/applications_pair_component";
import {
    openQrScanSettings,
    QrScanPermissionError,
    QrScanUnavailableError,
    scanQrCode,
} from "../plugins/qrScanPlugin";
import { InvalidPairingQrError } from "../services/pairing/pairingUri";
import { t } from "../i18n";

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };

const scan = vi.mocked(scanQrCode);
let host: HTMLElement;
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

const CLAIMED = { url: "https://odoo.example.org", database: "demo", username: "admin" };

function pairEnv() {
    return {
        router: {
            doRoutesMatch: () => false,
            getRouteParams: () => new Map([["mode", "scan"]]),
        },
        eventBus: new EventTarget(),
        pairingService: {
            loginPair: vi.fn(),
            claimQr: vi.fn(async () => CLAIMED),
            checkAndStoreChatPassword: vi.fn(async () => "refused"),
        },
        syncService: { listDatabases: vi.fn(async () => []) },
    };
}

/** Mounts the QR route on a fresh history entry, as the add page's choice does. */
async function mountScan(prepare: (env: ReturnType<typeof pairEnv>) => void = () => {}) {
    window.history.replaceState(null, "", "/applications/pair/scan");
    const env = pairEnv();
    prepare(env);
    await mountPage(env);
    return env;
}

/** The mounted page's app, destroyed as the router does when the page is left. */
let page: { destroy(): void } | null = null;

async function mountPage(env = pairEnv()) {
    const c: any = await mount(ApplicationsPairComponent, host, { props: {}, env });
    page = { destroy: () => c.__owl__.app.destroy() };
    await settle();
}

async function click(sel: string) {
    $<HTMLButtonElement>(sel)!.click();
    await settle();
}

/** Waits for the popstate a history.back() fires asynchronously in jsdom. */
async function popped() {
    await new Promise<void>((r) => window.addEventListener("popstate", () => r(), { once: true }));
    await settle();
}

/** The three choices, in order, named by their buttons. */
function choiceLabels(): string[] {
    return [...host.querySelectorAll("#app-pair__choices .app-pair__choice-list button")]
        .map((b) => b.textContent!.trim());
}

function expectChoices() {
    expect($("#app-pair__choices")).not.toBeNull();
    expect(choiceLabels()).toEqual([t("pairing.choice.paste"), t("pairing.choice.rescan"), t("pairing.choice.back")]);
}

beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    scan.mockReset();
    vi.mocked(openQrScanSettings).mockClear();
});

afterEach(() => {
    host.remove();
});

describe("pairing by QR: the camera first", () => {
    it("the QR route opens the scanner at once, without a button to press", async () => {
        scan.mockReturnValue(new Promise(() => {}));
        await mountScan();
        expect(scan).toHaveBeenCalledTimes(1);
        expect($("#app-pair__scanning")!.textContent).toBe(t("pairing.scan.opening"));
        expect($("#app-pair__choices")).toBeNull();
        expect($("#app-pair__paste")).toBeNull();
    });

    it("a read code is claimed and opens the chat password step, as before", async () => {
        scan.mockResolvedValue("erplibre://pair?code=abc");
        const env = await mountScan();
        expect(env.pairingService.claimQr).toHaveBeenCalledWith("erplibre://pair?code=abc", expect.anything());
        expect($("#app-pair__chat_password")).not.toBeNull();
        expect($(".app-pair__host")!.textContent).toBe("odoo.example.org");
    });

    it("a cancelled scan shows the three choices, the focus on their reason", async () => {
        scan.mockResolvedValue(null);
        const env = await mountScan();
        expectChoices();
        const message = $("#app-pair__choices-message")!;
        expect(message.textContent).toBe(t("pairing.scan.stopped"));
        expect(message.getAttribute("role")).toBeNull();
        expect($("#app-pair__choices")!.getAttribute("aria-labelledby")).toBe("app-pair__choices-message");
        expect(document.activeElement).toBe(message);
        expect(env.pairingService.claimQr).not.toHaveBeenCalled();
    });

    it("« Scan again » reopens the camera, and a read code then pairs", async () => {
        scan.mockResolvedValueOnce(null).mockResolvedValueOnce("erplibre://pair?code=abc");
        await mountScan();
        await click("#app-pair__choice-rescan");
        expect(scan).toHaveBeenCalledTimes(2);
        expect($("#app-pair__chat_password")).not.toBeNull();
    });

    it("« Paste a pairing link » opens the field, focused, and a pasted link pairs", async () => {
        scan.mockResolvedValue(null);
        const env = await mountScan();
        await click("#app-pair__choice-paste");
        const input = $<HTMLInputElement>("#app-pair__paste")!;
        expect(document.activeElement).toBe(input);
        expect($("label[for=app-pair__paste]")!.textContent).toBe(t("pairing.scan.paste_label"));
        input.value = "erplibre://pair?code=pasted";
        input.dispatchEvent(new Event("input"));
        await settle();
        $<HTMLFormElement>("#app-pair__form")!.dispatchEvent(new Event("submit", { cancelable: true }));
        await settle();
        expect(env.pairingService.claimQr).toHaveBeenCalledWith("erplibre://pair?code=pasted", expect.anything());
        expect($("#app-pair__chat_password")).not.toBeNull();
        expect(scan).toHaveBeenCalledTimes(1);
    });

    it("a pasted link refused keeps the field with its error", async () => {
        scan.mockResolvedValue(null);
        const env = await mountScan();
        env.pairingService.claimQr.mockRejectedValueOnce(new InvalidPairingQrError("scheme"));
        await click("#app-pair__choice-paste");
        const input = $<HTMLInputElement>("#app-pair__paste")!;
        input.value = "not a link";
        input.dispatchEvent(new Event("input"));
        await settle();
        $<HTMLFormElement>("#app-pair__form")!.dispatchEvent(new Event("submit", { cancelable: true }));
        await settle();
        expect($<HTMLInputElement>("#app-pair__paste")!.value).toBe("not a link");
        expect($(".app-pair__error")!.textContent).toBe(t("pairing.error.qr_scheme"));
    });

    it("Back from the pasted link, button or Android's, returns to the choices", async () => {
        scan.mockResolvedValue(null);
        await mountScan();
        await click("#app-pair__choice-paste");
        expect($("#app-pair__cancel")!.textContent!.trim()).toBe(t("pairing.choice.back"));
        const pop = popped();
        $<HTMLButtonElement>("#app-pair__cancel")!.click();
        await pop;
        expectChoices();
        expect(document.activeElement).toBe($("#app-pair__choices-message"));

        await click("#app-pair__choice-paste");
        const pop2 = popped();
        window.history.back();
        await pop2;
        expectChoices();
    });

    it("« Back » leaves for the previous page, as Android's Back does on the choices", async () => {
        scan.mockResolvedValue(null);
        await mountScan();
        const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
        try {
            await click("#app-pair__choice-back");
            expect(back).toHaveBeenCalledTimes(1);
            expect(scan).toHaveBeenCalledTimes(1);
        } finally {
            back.mockRestore();
        }
    });

    it("a refused camera goes straight to the choices with the reason, read as an alert", async () => {
        scan.mockRejectedValue(new QrScanPermissionError(false));
        await mountScan();
        expectChoices();
        const message = $("#app-pair__choices-message")!;
        expect(message.textContent).toBe(t("pairing.scan.camera_denied"));
        expect(message.getAttribute("role")).toBe("alert");
        expect($("#app-pair__camera-settings")).toBeNull();
    });

    it("a camera Android no longer asks for adds the app settings button", async () => {
        scan.mockRejectedValue(new QrScanPermissionError(true));
        await mountScan();
        expectChoices();
        expect($("#app-pair__choices-message")!.textContent).toBe(t("pairing.scan.camera_blocked"));
        await click("#app-pair__camera-settings");
        expect(openQrScanSettings).toHaveBeenCalledTimes(1);
    });

    it("a scanner that cannot run shows the choices with its reason", async () => {
        scan.mockRejectedValue(new QrScanUnavailableError("no camera"));
        await mountScan();
        expectChoices();
        expect($("#app-pair__choices-message")!.textContent).toBe(t("pairing.scan.unavailable"));
    });

    it("an invalid QR shows its error and the same three choices", async () => {
        scan.mockResolvedValue("https://example.org/not-a-pairing");
        await mountScan((env) => env.pairingService.claimQr.mockRejectedValueOnce(new InvalidPairingQrError("scheme")));
        expectChoices();
        const message = $("#app-pair__choices-message")!;
        expect(message.textContent).toBe(t("pairing.error.qr_scheme"));
        expect(message.getAttribute("role")).toBe("alert");
        expect(document.activeElement).toBe(message);
    });

    it("Back from the pasted link keeps the camera reason and the settings button", async () => {
        scan.mockRejectedValue(new QrScanPermissionError(true));
        await mountScan();
        await click("#app-pair__choice-paste");
        const pop = popped();
        $<HTMLButtonElement>("#app-pair__cancel")!.click();
        await pop;
        expectChoices();
        expect($("#app-pair__choices-message")!.textContent).toBe(t("pairing.scan.camera_blocked"));
        expect($("#app-pair__camera-settings")).not.toBeNull();

        await click("#app-pair__choice-paste");
        const pop2 = popped();
        window.history.back();
        await pop2;
        expect($("#app-pair__choices-message")!.textContent).toBe(t("pairing.scan.camera_blocked"));
        expect($("#app-pair__camera-settings")).not.toBeNull();
    });

    it("left by the navbar on the pasted link, a Back remounts on the field, and one more Back shows the choices", async () => {
        scan.mockResolvedValue(null);
        await mountScan();
        await click("#app-pair__choice-paste");
        // The navbar pushes the next page's entry, then the router unmounts this one
        window.history.pushState({}, "", "/notes");
        page!.destroy();
        const pop = popped();
        window.history.back();
        await pop;
        await mountPage();
        expect(scan).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe($("#app-pair__paste"));

        const pop2 = popped();
        window.history.back();
        await pop2;
        expectChoices();
        // The entry under is the scan's own: one more Back leaves the page
        expect(window.history.state).toEqual({ pairScanOpened: true });
        page!.destroy();
    });

    it("a Back that lands on the page again shows the choices, not the camera", async () => {
        scan.mockResolvedValue(null);
        await mountScan();
        host.remove();
        host = document.createElement("div");
        document.body.appendChild(host);
        await mount(ApplicationsPairComponent, host, { props: {}, env: pairEnv() });
        await settle();
        expect(scan).toHaveBeenCalledTimes(1);
        expectChoices();
        expect($("#app-pair__choices-message")!.textContent).toBe(t("pairing.scan.stopped"));
    });
});
