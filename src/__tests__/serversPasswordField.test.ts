// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the pages on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<div class="heading-stub"/>`;
    }
    return { HeadingComponent };
});
vi.mock("../utils/biometryUtils", () => ({ BiometryUtils: { authenticateIfAvailable: vi.fn(async () => true) } }));
vi.mock("../services/security/pwnedOffer", () => ({
    offerPwnedCheck: vi.fn(async () => {}),
    defaultOfferDeps: vi.fn(() => ({})),
}));

import { mount } from "@odoo/owl";
import { Dialog } from "@capacitor/dialog";
import { ServersAddComponent } from "../components/servers/add/servers_add_component";
import { ServersEditComponent } from "../components/servers/edit/servers_edit_component";
import { t } from "../i18n";
import { translations as en } from "../i18n/en";
import { translations as fr } from "../i18n/fr";
import { declsOf, sheet } from "./themeSheets";

/** Owl renders on the next animation frame. */
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };

const SERVER = {
    host: "ssh.example.test", port: 22, username: "deploy", authType: "password",
    password: "", privateKey: "", passphrase: "", label: "", deployPath: "~/erplibre",
};

let host: HTMLElement;
let back: ReturnType<typeof vi.spyOn>;

const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const eyeOf = (id: string) => $<HTMLInputElement>(`#${id}`)!.parentElement!.querySelector<HTMLButtonElement>("button.password-field__eye")!;

async function type(id: string, value: string) {
    const input = $<HTMLInputElement>(`#${id}`)!;
    input.value = value;
    input.dispatchEvent(new Event("input"));
    await settle();
}

async function click(el: HTMLElement) {
    el.click();
    await settle();
}

async function submit(form: HTMLFormElement) {
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
}

/** Asserts the field's type and its eye's pressed state and TalkBack label. */
function expectShown(id: string, shown: boolean) {
    const eye = eyeOf(id);
    expect(eye.getAttribute("type"), id).toBe("button");
    expect($<HTMLInputElement>(`#${id}`)!.getAttribute("type"), id).toBe(shown ? "text" : "password");
    expect(eye.getAttribute("aria-pressed"), id).toBe(shown ? "true" : "false");
    expect(eye.getAttribute("aria-label"), id).toBe(t(shown ? "app_form.hide_password" : "app_form.show_password"));
}

/** Mounts the edit page on a server whose stored fields are SERVER overridden by `stored`. */
async function mountEdit(stored: Partial<typeof SERVER> = {}) {
    window.history.replaceState({}, "", `/servers/edit?host=${SERVER.host}&username=${SERVER.username}`);
    const env = {
        serverService: {
            getMatch: vi.fn(async () => ({ ...SERVER, ...stored })),
            edit: vi.fn(async () => {}),
        },
    };
    await mount(ServersEditComponent, host, { props: {}, env });
    await settle();
    return env;
}

async function mountAdd() {
    const env = { serverService: { add: vi.fn(async () => {}) } };
    await mount(ServersAddComponent, host, { props: {}, env });
    await settle();
    return env;
}

/** Unchecks or checks « Conserver les identifiants actuels » on the edit page. */
async function setKeep(keep: boolean) {
    const box = $<HTMLInputElement>("#server-edit__keep-credentials")!;
    box.checked = keep;
    box.dispatchEvent(new Event("input"));
    await settle();
}

beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    back = vi.spyOn(window.history, "back").mockImplementation(() => {});
});

afterEach(() => {
    host.remove();
    back.mockRestore();
});

describe("server edit form password", () => {
    it("the password and its eye appear only once « Conserver » is unchecked", async () => {
        await mountEdit();
        expect($("#server-edit__keep-credentials")!.closest("label")!.textContent!.trim())
            .toBe(t("label.keep_current_credentials"));
        expect($("#server-edit__password")).toBeNull();
        expect($("button.password-field__eye")).toBeNull();
        await setKeep(false);
        expectShown("server-edit__password", false);
    });

    it("the eye shows and masks the password, the typed value kept", async () => {
        await mountEdit();
        await setKeep(false);
        await type("server-edit__password", "s3cret");
        await click(eyeOf("server-edit__password"));
        expectShown("server-edit__password", true);
        expect($<HTMLInputElement>("#server-edit__password")!.value).toBe("s3cret");
        await click(eyeOf("server-edit__password"));
        expectShown("server-edit__password", false);
        expect($<HTMLInputElement>("#server-edit__password")!.value).toBe("s3cret");
    });

    it("« Conserver » checked again masks the password when it comes back", async () => {
        await mountEdit();
        await setKeep(false);
        await click(eyeOf("server-edit__password"));
        expectShown("server-edit__password", true);
        await setKeep(true);
        expect($("#server-edit__password")).toBeNull();
        await setKeep(false);
        expectShown("server-edit__password", false);
    });

    it("the save sends the typed password and masks it again", async () => {
        const env = await mountEdit();
        await setKeep(false);
        await type("server-edit__password", "s3cret");
        await click(eyeOf("server-edit__password"));
        await submit($<HTMLFormElement>("#server-edit__form")!);
        expect(env.serverService.edit).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ password: "s3cret" }),
            { ignoreCredential: false },
        );
        expectShown("server-edit__password", false);
    });

    it("the stored password never reaches the field the eye reveals", async () => {
        await mountEdit({ password: "stored-pw-7f3" });
        await setKeep(false);
        expect($<HTMLInputElement>("#server-edit__password")!.value).toBe("");
        await click(eyeOf("server-edit__password"));
        expectShown("server-edit__password", true);
        expect($<HTMLInputElement>("#server-edit__password")!.value).toBe("");
        expect(host.innerHTML).not.toContain("stored-pw-7f3");
    });

    it("the stored key and passphrase never reach the form", async () => {
        await mountEdit({ authType: "key", privateKey: "stored-key-pem-7f3", passphrase: "stored-phrase-7f3" });
        await setKeep(false);
        expect($<HTMLTextAreaElement>("#server-edit__private-key")!.value).toBe("");
        expect($<HTMLInputElement>("#server-edit__passphrase")!.value).toBe("");
        await click(eyeOf("server-edit__passphrase"));
        expect($<HTMLInputElement>("#server-edit__passphrase")!.value).toBe("");
        expect(host.innerHTML).not.toContain("stored-");
    });

    it("« Conserver » checked saves with the stored credentials left to the service", async () => {
        const env = await mountEdit({ password: "stored-pw-7f3" });
        await submit($<HTMLFormElement>("#server-edit__form")!);
        expect(env.serverService.edit).toHaveBeenCalledWith(
            expect.anything(), expect.anything(), { ignoreCredential: true },
        );
    });

    it.each([
        ["password", {}],
        ["key", { authType: "key" }],
    ] as const)("%s: « Conserver » unchecked refuses an empty credential", async (_kind, stored) => {
        vi.mocked(Dialog.alert).mockClear();
        const env = await mountEdit({ password: "stored-pw-7f3", privateKey: "stored-key-pem-7f3", ...stored });
        await setKeep(false);
        await submit($<HTMLFormElement>("#server-edit__form")!);
        expect(env.serverService.edit).not.toHaveBeenCalled();
        expect(Dialog.alert).toHaveBeenCalled();
    });

    it("the key passphrase has its own eye", async () => {
        await mountEdit();
        await setKeep(false);
        $<HTMLInputElement>('input[name="authType"][value="key"]')!.dispatchEvent(new Event("change"));
        await settle();
        expect($("#server-edit__password")).toBeNull();
        await type("server-edit__passphrase", "phrase");
        await click(eyeOf("server-edit__passphrase"));
        expectShown("server-edit__passphrase", true);
        expect($<HTMLInputElement>("#server-edit__passphrase")!.value).toBe("phrase");
    });
});

describe("server add form password", () => {
    it("the password always has its eye, masked at first", async () => {
        await mountAdd();
        expectShown("server-add__password", false);
        expect($<HTMLInputElement>("#server-add__password")!.required).toBe(true);
        expect($<HTMLInputElement>("#server-add__password")!.getAttribute("autocomplete")).toBe("off");
    });

    it("the eye shows and masks the password, the typed value kept", async () => {
        await mountAdd();
        await type("server-add__password", "s3cret");
        await click(eyeOf("server-add__password"));
        expectShown("server-add__password", true);
        await click(eyeOf("server-add__password"));
        expectShown("server-add__password", false);
        expect($<HTMLInputElement>("#server-add__password")!.value).toBe("s3cret");
    });

    it("the save sends the typed password and masks it again", async () => {
        const env = await mountAdd();
        await type("server-add__host", "ssh.example.test");
        await type("server-add__username", "deploy");
        await type("server-add__password", "s3cret");
        await click(eyeOf("server-add__password"));
        await submit($<HTMLFormElement>("#server-add__form")!);
        expect(env.serverService.add).toHaveBeenCalledWith(expect.objectContaining({ password: "s3cret" }));
        expectShown("server-add__password", false);
    });
});

describe("server forms labels and layout", () => {
    it("the auth and keep labels are translated in both languages", () => {
        for (const key of ["label.auth_private_key", "label.keep_current_credentials"]) {
            expect(en[key], key).toBeTruthy();
            expect(fr[key], key).toBeTruthy();
        }
        expect(fr["label.keep_current_credentials"]).toBe("Conserver les identifiants actuels");
    });

    it.each(["add", "edit"])("%s: the label gap goes to the password row, not to its input", (kind) => {
        const css = sheet(`components/servers/${kind}/servers_${kind}_component.scss`);
        const group = `#servers-${kind}-component .server-${kind}__form-group`;
        expect(declsOf(css, `${group} .password-field`)).toMatchObject({ "margin-top": "0.5em" });
        expect(declsOf(css, `${group} .password-field > input`)).toMatchObject({ "margin-top": "0" });
    });
});
