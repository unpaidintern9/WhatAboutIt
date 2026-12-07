import { BrowserWindow, session, type WebContents } from "electron";
import { AI_GATEWAY } from "../shared/studio-ai";

const signInUrl = AI_GATEWAY + "/desktop/sign-in";

export class StudioSessionExpired extends Error {}

export class StudioAiSignIn {
  readonly session = session.fromPartition("persist:wai-private-studio-ai");
  private portal?: BrowserWindow;
  private loading?: Promise<void>;

  constructor(private readonly owner: WebContents) {}

  async hasSession() {
    // A URL-only lookup excludes partitioned cookies even for the same host.
    const cookies = await this.session.cookies.get({ domain: new URL(AI_GATEWAY).hostname, name: "__Host-wai_session" });
    return cookies.length > 0;
  }

  private async getPortal() {
    if (this.owner.isDestroyed()) throw new Error("Studio was closed.");
    if (!this.portal || this.portal.isDestroyed()) {
      const win = new BrowserWindow({
        width: 470, height: 340, show: false, autoHideMenuBar: true,
        parent: BrowserWindow.fromWebContents(this.owner) ?? undefined,
        title: "Sign in to Studio AI",
        webPreferences: { session: this.session, backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false }
      });
      this.portal = win;
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (event, target) => {
        if (target !== signInUrl && target !== signInUrl + "#connected") event.preventDefault();
      });
      win.webContents.on("will-redirect", event => event.preventDefault());
      win.setMenu(null);
      this.loading = win.loadURL(signInUrl);
    }
    const win = this.portal;
    try {
      await this.loading;
      if (win.isDestroyed() || win.webContents.getURL().split("#")[0] !== signInUrl) throw new Error();
      return win;
    } catch {
      if (!win.isDestroyed()) win.destroy();
      throw new Error("Could not load Morgan’s Studio sign-in page. Check the connection and try again.");
    }
  }

  async signIn() {
    // A new interactive form must be able to signal a fresh successful login.
    this.close();
    const win = await this.getPortal();
    await new Promise<void>((resolve, reject) => {
      const cancelled = () => reject(new Error("Studio sign-in was cancelled."));
      win.once("closed", cancelled);
      const connected = (_event: Electron.Event, target: string, mainFrame: boolean) => {
        if (!mainFrame || target !== signInUrl + "#connected") return;
        win.removeListener("closed", cancelled);
        win.webContents.removeListener("did-navigate-in-page", connected);
        win.hide();
        resolve();
      };
      win.webContents.on("did-navigate-in-page", connected);
      win.show();
      win.focus();
    });
    await this.session.cookies.flushStore();
  }

  async exchange(action: "refresh" | "logout"): Promise<Record<string, unknown>> {
    const win = await this.getPortal();
    // Only these two gateway-owned calls run in the first-party page. The HttpOnly
    // session cookie stays in its isolated browser partition.
    const script = action === "refresh" ? "window.studioSession.refresh()" : "window.studioSession.logout()";
    let response: { status: number; data: Record<string, unknown> };
    try {
      response = await win.webContents.executeJavaScript(script);
    } catch {
      // A transport timeout in the sign-in page arrives as a cross-realm DOMException.
      this.close();
      throw new Error("Studio could not reach the private sign-in service. Check the connection and try again.");
    }
    if (response.status === 401) {
      await this.forget();
      throw new StudioSessionExpired("Your Studio session expired or was revoked. Sign in again.");
    }
    if (response.status !== 200) throw new Error("Studio session " + action + " failed (HTTP " + response.status + ").");
    return response.data;
  }

  async forget() {
    await this.session.clearStorageData({ storages: ["cookies"] });
    await this.session.cookies.flushStore();
  }

  close() {
    if (this.portal && !this.portal.isDestroyed()) this.portal.destroy();
    this.portal = undefined;
    this.loading = undefined;
  }
}
