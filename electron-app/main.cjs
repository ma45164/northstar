const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const net = require("node:net");
const path = require("node:path");

app.setName("Northstar POS");

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const projectRoot = path.resolve(__dirname, "..");
  const appWindows = new Set();
  let mainWindow = null;
  let serverProcess = null;
  let serverStartError = null;
  let serverStartupOutput = "";
  let serverUrl = "";
  let isQuitting = false;

  app.on("second-instance", () => {
    const window = mainWindow || appWindows.values().next().value;
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  function getAvailablePort() {
    return new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          server.close();
          reject(new Error("Could not allocate a local POS port."));
          return;
        }
        server.close((error) => error ? reject(error) : resolve(address.port));
      });
    });
  }

  function hasDatabaseUrl(configPath) {
    if (process.env.DATABASE_URL?.trim()) return true;
    if (!existsSync(configPath)) return false;
    return readFileSync(configPath, "utf8").split(/\r?\n/).some((line) => {
      const match = line.match(/^\s*(?:export\s+)?DATABASE_URL\s*=\s*(.*?)\s*$/);
      if (!match) return false;
      const value = match[1].replace(/^(['"])(.*)\1$/, "$2").trim();
      return value.length > 0 && !value.startsWith("#");
    });
  }

  function readConfigSetting(configPath, name) {
    if (!existsSync(configPath)) return "";
    const settingPattern = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*(.*?)\\s*$`);
    let value = "";
    readFileSync(configPath, "utf8").split(/\r?\n/).forEach((line) => {
      const match = line.match(settingPattern);
      if (match) value = match[1].replace(/^(['"])(.*)\1$/, "$2").trim();
    });
    return value;
  }

  function writeConfigSetting(configPath, name, value) {
    const contents = readFileSync(configPath, "utf8");
    const lineEnding = contents.includes("\r\n") ? "\r\n" : "\n";
    const lines = contents.split(/\r?\n/);
    const settingPattern = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
    let settingIndex = -1;
    lines.forEach((line, index) => {
      if (settingPattern.test(line)) settingIndex = index;
    });

    if (settingIndex >= 0) {
      lines[settingIndex] = `${name}=${value}`;
    } else {
      if (lines[lines.length - 1] === "") lines.pop();
      lines.push(`${name}=${value}`);
    }
    writeFileSync(configPath, `${lines.join(lineEnding)}${lineEnding}`, "utf8");
  }

  function isValidSmtpSettingsEncryptionKey(value) {
    if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) return false;
    const key = Buffer.from(value, "base64");
    return key.length === 32 && key.toString("base64") === value;
  }

  function preparePackagedConfig() {
    const configPath = path.join(app.getPath("userData"), ".env.local");
    if (!existsSync(configPath)) {
      mkdirSync(path.dirname(configPath), { recursive: true });
      writeFileSync(
        configPath,
        "# Private Northstar POS desktop settings.\nDATABASE_URL=\n",
        { flag: "wx", mode: 0o600 },
      );
    }
    if (!hasDatabaseUrl(configPath)) {
      throw new Error(
        `Set DATABASE_URL in this private configuration file, then restart Northstar POS:\n${configPath}`,
      );
    }

    let smtpSettingsEncryptionKey = readConfigSetting(
      configPath,
      "SMTP_SETTINGS_ENCRYPTION_KEY",
    );
    if (smtpSettingsEncryptionKey) {
      if (!isValidSmtpSettingsEncryptionKey(smtpSettingsEncryptionKey)) {
        throw new Error(
          `SMTP_SETTINGS_ENCRYPTION_KEY in this private configuration file must be a base64-encoded 32-byte key. Restore the original key or correct the entry, then restart Northstar POS:\n${configPath}`,
        );
      }
    } else {
      smtpSettingsEncryptionKey =
        process.env.SMTP_SETTINGS_ENCRYPTION_KEY?.trim() || randomBytes(32).toString("base64");
      if (!isValidSmtpSettingsEncryptionKey(smtpSettingsEncryptionKey)) {
        throw new Error(
          "SMTP_SETTINGS_ENCRYPTION_KEY must be a base64-encoded 32-byte key.",
        );
      }
      writeConfigSetting(
        configPath,
        "SMTP_SETTINGS_ENCRYPTION_KEY",
        smtpSettingsEncryptionKey,
      );
    }

    return { configPath, smtpSettingsEncryptionKey };
  }

  function startServer(port, packagedConfig) {
    let args;
    let cwd;
    if (app.isPackaged) {
      const standaloneDirectory = path.join(process.resourcesPath, "next-app", "standalone");
      const serverPath = path.join(standaloneDirectory, "server.js");
      if (!existsSync(serverPath)) {
        throw new Error("The bundled POS server is missing. Rebuild the desktop installer.");
      }
      args = [];
      if (packagedConfig) args.push(`--env-file=${packagedConfig.configPath}`);
      args.push(serverPath);
      cwd = standaloneDirectory;
    } else {
      const nextCli = path.join(projectRoot, "node_modules", "next", "dist", "bin", "next");
      if (!existsSync(nextCli)) {
        throw new Error("Next.js is not installed. Run npm.cmd install before starting Electron.");
      }
      args = [nextCli, "dev", "--hostname", "127.0.0.1", "--port", String(port)];
      cwd = projectRoot;
    }

    serverProcess = spawn(process.execPath, args, {
      cwd,
      env: {
        ...process.env,
        ...(packagedConfig
          ? { SMTP_SETTINGS_ENCRYPTION_KEY: packagedConfig.smtpSettingsEncryptionKey }
          : {}),
        ELECTRON_RUN_AS_NODE: "1",
        HOSTNAME: "127.0.0.1",
        NORTHSTAR_ELECTRON_DESKTOP: "1",
        NODE_ENV: app.isPackaged ? "production" : "development",
        PORT: String(port),
      },
      stdio: app.isPackaged ? ["ignore", "ignore", "pipe"] : "inherit",
      windowsHide: true,
    });

    serverProcess.once("error", (error) => {
      serverStartError = error;
    });
    if (app.isPackaged) {
      serverProcess.stderr.setEncoding("utf8");
      serverProcess.stderr.on("data", (output) => {
        serverStartupOutput = `${serverStartupOutput}${output}`.slice(-6_000);
      });
    }

    serverProcess.once("exit", (code) => {
      if (isQuitting) return;
      if (appWindows.size > 0) {
        dialog.showErrorBox(
          "Northstar POS server stopped",
          `The local POS server exited unexpectedly (code ${code ?? "unknown"}). Restart the app and check its database configuration.`,
        );
        app.quit();
      }
    });
  }

  async function waitForServer(port) {
    const healthUrl = `http://127.0.0.1:${port}/api/health`;
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (serverStartError) {
        throw new Error(`The local POS server could not start: ${serverStartError.message}`);
      }
      if (!serverProcess || serverProcess.exitCode !== null) {
        const output = serverStartupOutput.trim();
        throw new Error(
          `The local POS server exited before it became ready.${output ? `\n\n${output}` : ""}`,
        );
      }
      try {
        const response = await fetch(healthUrl, { signal: AbortSignal.timeout(1_500) });
        if (response.ok) return;
        if (response.status === 503) {
          throw new Error("PostgreSQL is unavailable. Check DATABASE_URL and confirm the database is running.");
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("PostgreSQL is unavailable.")) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    throw new Error("The local POS server did not become ready within 45 seconds.");
  }

  function createAppWindow() {
    const window = new BrowserWindow({
      width: 1440,
      height: 920,
      minWidth: 960,
      minHeight: 640,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: "#f5f7fb",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, "preload.cjs"),
        sandbox: true,
      },
    });
    appWindows.add(window);

    const appOrigin = new URL(serverUrl).origin;
    window.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const target = new URL(url);
        if ((target.protocol === "https:" || target.protocol === "http:") && target.origin !== appOrigin) {
          void shell.openExternal(target.href);
        }
      } catch {
        return { action: "deny" };
      }
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event, url) => {
      try {
        const target = new URL(url);
        if (target.origin !== appOrigin) {
          event.preventDefault();
          if (target.protocol === "https:" || target.protocol === "http:") {
            void shell.openExternal(target.href);
          }
        }
      } catch {
        event.preventDefault();
      }
    });
    window.once("ready-to-show", () => window.show());
    window.on("closed", () => {
      appWindows.delete(window);
      if (mainWindow === window) mainWindow = null;
    });
    void window.loadURL(serverUrl);
    return window;
  }

  function openWindow() {
    mainWindow = createAppWindow();
  }

  ipcMain.handle("northstar:open-new-window", (event) => {
    let senderOrigin = "";
    try {
      senderOrigin = new URL(event.sender.getURL()).origin;
    } catch {
      throw new Error("Could not verify the request to open a Northstar window.");
    }
    if (!serverUrl || senderOrigin !== new URL(serverUrl).origin) {
      throw new Error("Only the Northstar POS app can open another window.");
    }
    createAppWindow();
    return true;
  });

  app.whenReady().then(async () => {
    try {
      const packagedConfig = app.isPackaged ? preparePackagedConfig() : null;
      const port = await getAvailablePort();
      serverUrl = `http://127.0.0.1:${port}`;
      startServer(port, packagedConfig);
      await waitForServer(port);
      openWindow();
    } catch (error) {
      dialog.showErrorBox(
        "Northstar POS could not start",
        error instanceof Error ? error.message : "The desktop app could not start.",
      );
      app.quit();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverUrl) openWindow();
  });

  app.on("before-quit", () => {
    isQuitting = true;
    if (serverProcess && serverProcess.exitCode === null) serverProcess.kill();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
