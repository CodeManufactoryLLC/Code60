import {
  Checkmark,
  CheckmarkFilled,
  ChevronDown,
  Cloud,
  CloudUpload,
  Copy,
  Globe,
  Launch,
  View,
  ViewOff,
  Wifi,
} from "@carbon/icons-react";
import { InlineLoading, SelectItem } from "@carbon/react";
import { QRCodeSVG } from "qrcode.react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  GATEWAY_LIMITS,
  type LanDevice,
  type LanDeviceForget,
  type LanDevices,
  type WebServerCode,
  type WebServerStatus,
} from "../bridge/index.js";
import { AccessKeyQR } from "./access-key-qr.js";
import { defaults, monthly, quickCreate, sizes, templateUrl } from "./aws-launch.js";
import { copyText } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox } from "./carbon/choices.js";
import { Select, TextInput } from "./carbon/fields.js";
import { Switch as CarbonSwitch } from "./carbon/switch.js";
import { formatDateTime } from "./date-format.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { Modal } from "./modal.js";
import { pageDefinitions } from "./navigation.js";
import { PageTitle } from "./page-title.js";

/**
 * One line about a remembered device. Its tab sessions are not shown: a closed tab keeps its
 * session until it expires, so a count would overstate what is open.
 */
export function lanDeviceDetail(device: LanDevice): string {
  return `Last used ${formatDateTime(device.lastSeenAt)}. Paired ${formatDateTime(device.pairedAt)}.`;
}

/** The remembered LAN devices, listed on the localhost page only. */
export function PairedDevices({
  devices,
  busy,
  onForget,
}: {
  devices: LanDevices;
  busy: boolean;
  onForget(request: LanDeviceForget): void;
}) {
  return (
    <section className="web-server-devices" aria-label="Paired devices">
      {devices.devices.length > 0 && <h3>Paired devices</h3>}
      {devices.error && <ErrorNotice message={devices.error} />}
      {devices.devices.length === 0 ? (
        !devices.error && <p>No paired devices</p>
      ) : (
        <ul className="web-server-device-list" aria-label="Paired devices">
          {devices.devices.map((device) => (
            <li className="web-server-device" key={device.id}>
              <span className="web-server-device-name">
                <strong>{device.label}</strong>
                <small className="web-server-device-detail">
                  {device.origin}. {lanDeviceDetail(device)}
                </small>
              </span>
              <AppButton
                type="button"
                variant="secondary"
                disabled={busy}
                aria-label={`Forget ${device.label}`}
                onClick={() => onForget({ id: device.id })}
              >
                Forget
              </AppButton>
            </li>
          ))}
        </ul>
      )}
      {(devices.devices.length > 1 || devices.error) && (
        <div>
          <AppButton
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => onForget({ all: true })}
          >
            Forget all
          </AppButton>
        </div>
      )}
    </section>
  );
}

export function serverOrigin(value: string) {
  try {
    const address = value.trim();
    const url = new URL(address);
    return url.protocol === "https:" && (address === url.origin || address === url.origin + "/")
      ? url.origin
      : null;
  } catch {
    return null;
  }
}
function CopyButton({
  value,
  label,
  disabled,
}: {
  value: string;
  label: string;
  disabled: boolean;
}) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), 2500);
    return () => clearTimeout(timer);
  }, [feedback]);
  const copy = async () => {
    try {
      await copyText(value);
      setFeedback("On clipboard");
    } catch {
      setFeedback("Copy failed");
    }
  };
  return (
    <AppButton
      className="small access-copy"
      variant="quiet"
      aria-label={label}
      disabled={disabled}
      onClick={() => void copy()}
    >
      {feedback === "On clipboard" ? <Checkmark /> : <Copy />}
      <span aria-live="polite">{feedback || label}</span>
    </AppButton>
  );
}

const pairCommand = "sudo /usr/local/sbin/code60-server pair";

export function AwsNetworkHelp({ template }: { template: string }) {
  return template.endsWith("/server-v2.json") ? (
    <li>
      Leave <strong>ClientCidr</strong> blank to sign in from anywhere. Anyone can reach the sign-in
      page. Only invited users can sign in. To limit access to one network, enter its public IPv4
      range. Switching modes later requires a new stack.
    </li>
  ) : (
    <li>
      For <strong>ClientCidr</strong>, enter{" "}
      <a href="https://checkip.amazonaws.com/" target="_blank" rel="noopener noreferrer">
        your public IPv4 address
      </a>{" "}
      and add <code>/32</code>. If your address changes, update this setting in AWS.
    </li>
  );
}

export function AwsLaunch() {
  const [type, setType] = useState(defaults.type);
  const guide = useRef<HTMLDetailsElement>(null);
  const options = { ...defaults, type };
  const cost = Object.values(monthly(options)).reduce((total, item) => total + item, 0);
  const url = quickCreate(templateUrl, "us-east-1", options);
  return (
    <section className="access-section" aria-label="Run Code60 on AWS">
      <h2>
        <CloudUpload size={24} />
        Run Code60 on AWS
      </h2>
      <div className="aws-launch">
        <Select
          size="lg"
          labelText="Server size"
          value={type}
          onChange={(event) => setType(event.target.value)}
        >
          {sizes.map((size) => (
            <SelectItem key={size.type} value={size.type} text={size.label} />
          ))}
        </Select>
        <div className="aws-price">
          <span>Monthly estimate</span>
          <output aria-live="polite" aria-label="Monthly estimate">
            ${cost.toFixed(2)} USD
          </output>
        </div>
        <AppButton
          variant="primary"
          onClick={() => {
            if (guide.current) guide.current.open = true;
            window.open(url, "_blank", "noopener,noreferrer");
          }}
        >
          Deploy on AWS <Launch size={16} aria-hidden="true" />
        </AppButton>
      </div>
      <p>US East (N. Virginia) · 200 GiB · 7 daily backups · AI costs extra</p>
      <details className="access-help aws-help" ref={guide}>
        <summary>
          <ChevronDown size={16} />
          AWS setup and first sign-in
        </summary>
        <h3>Before you start</h3>
        <p>
          Use an AWS account with a public domain in Route 53. Have your email and an authenticator
          app ready. For an AWS Free plan, check eligibility and choose Small.
        </p>
        <p>
          AWS opens a review form. Charges start when you create the stack. Traffic and storage can
          change your bill. Disks and backups can still cost money after deletion.
        </p>
        <h3>Create your server</h3>
        <ol>
          <li>
            In AWS, choose your domain under <strong>HostedZone</strong>. For{" "}
            <strong>Hostname</strong>, enter a new lowercase address such as{" "}
            <code>code60.example.com</code>. Leave out <code>https://</code> and the trailing slash.
            Enter your email under <strong>AdminEmail</strong>.
          </li>
          <AwsNetworkHelp template={templateUrl} />
          <li>
            Leave <strong>RestoreSnapshot</strong> blank. Review the settings, acknowledge the
            permissions and choose <strong>Create stack</strong>.
          </li>
        </ol>
        <h3>Connect your browser</h3>
        <ol>
          <li>
            Wait for <strong>CREATE_COMPLETE</strong>. In <strong>Outputs</strong>, copy{" "}
            <strong>ServerUrl</strong> into <strong>Server address</strong> below and choose{" "}
            <strong>Connect</strong>.
          </li>
          <li>
            Sign in with the temporary password from your invitation. Set a password and add your
            authenticator app.
          </li>
          <li>
            Open{" "}
            <a
              href="https://us-east-1.console.aws.amazon.com/ec2/home?region=us-east-1#Instances:"
              target="_blank"
              rel="noopener noreferrer"
            >
              EC2 → Instances
            </a>{" "}
            and select the <strong>InstanceId</strong> from Outputs. Choose{" "}
            <strong>Connect → Session Manager → Connect</strong>.
          </li>
          <li>
            Run this command in the <strong>AWS browser terminal</strong>.
            <div className="access-value">
              <code>{pairCommand}</code>
              <CopyButton value={pairCommand} label="Copy command" disabled={false} />
            </div>
          </li>
          <li>
            Enter the pairing code in Code60 within 60 seconds. Choose{" "}
            <strong>Connect to Code60</strong>, then <strong>Take control</strong>. If the code
            expires, run the command again.
          </li>
        </ol>
      </details>
    </section>
  );
}

export function WebServerPage({
  api,
  visible,
  readOnly = false,
}: {
  api: ApplicationClient;
  visible: boolean;
  readOnly?: boolean;
}) {
  const [showKey, setShowKey] = useState(false);
  const [replaceKey, setReplaceKey] = useState(false);
  const [deviceError, setDeviceError] = useState("");
  const [status, setStatus] = useState<WebServerStatus | null>(null);
  const [code, setCode] = useState<WebServerCode | null>(null);
  const [opening, setOpening] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [email, setEmail] = useState("");
  const [pairByEmail, setPairByEmail] = useState(true);
  const [internetCode, setInternetCode] = useState<WebServerCode | null>(null);
  const [addressError, setAddressError] = useState("");
  const [serverAddress, setServerAddress] = useState("");
  const internet = status?.internet;
  const [devices, setDevices] = useState<LanDevices | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The status poll keeps trying on its own, so its failure clears once a read succeeds.
  const [statusError, setStatusError] = useState("");
  const generation = useRef(0);
  const revision = useRef(0);
  const inFlight = useRef(false);
  const lastStatus = useRef<WebServerStatus | null>(null);
  const lastDevices = useRef<string | undefined>(undefined);
  const applyStatus = useCallback((next: WebServerStatus) => {
    if (next.internet?.state === "listening" && next.internet.keyAvailable === false) {
      setInternetCode(null);
      setReplaceKey(false);
      setShowKey(false);
    }
    // The poll runs every second: a status read the same as the last one changes nothing.
    if (lastStatus.current && JSON.stringify(lastStatus.current) === JSON.stringify(next)) return;
    if (lastStatus.current?.url !== next.url || !next.enabled || !next.canManage) setCode(null);
    if (
      next.internet?.state !== "listening" ||
      lastStatus.current?.internet?.state !== "listening" ||
      next.internet.url !== lastStatus.current.internet.url
    )
      setInternetCode(null);
    lastStatus.current = next;
    setStatus(next);
  }, []);
  useEffect(() => {
    setCode(null);
    setInternetCode(null);
    setShowKey(false);
    setReplaceKey(false);
    const current = ++generation.current;
    if (!visible || readOnly || !api.webServerStatus) return;
    let timer: ReturnType<typeof setTimeout>;
    // While the window is hidden the poll parks, and showing the window starts it again. Without
    // a document (a server render or a test without a DOM) the window counts as shown.
    const page = typeof document === "undefined" ? undefined : document;
    const hidden = () => page?.hidden === true;
    let parked = false;
    const poll = async () => {
      if (hidden()) {
        parked = true;
        return;
      }
      if (inFlight.current) {
        timer = setTimeout(() => void poll(), 1_000);
        return;
      }
      const observed = revision.current;
      try {
        const next = await api.webServerStatus?.();
        if (generation.current !== current || !next) return;
        if (revision.current !== observed) {
          if (generation.current === current) timer = setTimeout(() => void poll(), 1_000);
          return;
        }
        applyStatus(next);
        setStatusError("");
        setNow(Date.now());
        // A device-list failure says nothing about the Internet link.
        try {
          const listed = next.canManage ? await api.lanDevices?.() : undefined;
          if (generation.current === current && revision.current === observed) {
            setDeviceError("");
            const listedText = JSON.stringify(listed ?? null);
            if (listedText !== lastDevices.current) {
              lastDevices.current = listedText;
              setDevices(listed ?? null);
            }
          }
        } catch {
          if (generation.current === current && revision.current === observed)
            setDeviceError("Could not load paired devices. Code60 will try again.");
        }
      } catch {
        if (generation.current === current && revision.current === observed) {
          setStatusError("Could not check access. Code60 will try again.");
          setShowKey(false);
          setReplaceKey(false);
        }
      }
      if (generation.current === current) timer = setTimeout(() => void poll(), 1_000);
    };
    const resume = () => {
      if (hidden()) setShowKey(false);
      if (!parked || hidden() || generation.current !== current) return;
      parked = false;
      void poll();
    };
    page?.addEventListener("visibilitychange", resume);
    void poll();
    return () => {
      generation.current++;
      clearTimeout(timer);
      page?.removeEventListener("visibilitychange", resume);
    };
  }, [api, visible, readOnly, applyStatus]);
  useEffect(() => {
    if (code && code.expiresAt <= now) setCode(null);
    if (internetCode && internetCode.expiresAt <= now) setInternetCode(null);
  }, [code, now, internetCode]);
  const newCode = async () => {
    if (!api.createWebServerCode) throw new Error("LAN pairing is unavailable.");
    const current = generation.current;
    const next = await api.createWebServerCode();
    if (generation.current === current) {
      setCode(next);
      setNow(Date.now());
    }
  };
  const action = async (perform: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    revision.current++;
    setBusy(true);
    setError("");
    try {
      await perform();
    } catch (cause) {
      setError(errorMessage(cause, "Could not change access settings."));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const forget = (request: LanDeviceForget) =>
    action(async () => {
      if (!api.forgetLanDevices) throw new Error("Paired devices are unavailable.");
      const current = generation.current;
      const next = await api.forgetLanDevices(request);
      if (generation.current === current) setDevices(next);
    });
  const change = (enabled: boolean) =>
    action(async () => {
      if (!api.setWebServerEnabled) throw new Error("Remote Access Beta is unavailable.");
      setCode(null);
      const current = generation.current;
      const next = await api.setWebServerEnabled({ enabled });
      if (generation.current !== current) return;
      applyStatus(next);
      if (next.enabled && next.state === "listening") await newCode();
    });
  const manageInternet = (enabled: boolean) =>
    action(async () => {
      if (!api.setInternetAccess || !api.webServerStatus)
        throw Error("Use Desktop to start a link.");
      const current = generation.current;
      setInternetCode(null);
      setOpening(enabled);
      try {
        await api.setInternetAccess(
          enabled
            ? {
                enabled: true,
                email: email.trim(),
                ...(pairByEmail ? { pairByEmail: true as const } : {}),
              }
            : { enabled: false },
        );
      } finally {
        setOpening(false);
      }
      const next = await api.webServerStatus();
      if (current === generation.current) {
        applyStatus(next);
        setEmail("");
        setPairByEmail(true);
      }
    });
  // The start operation is waiting for public DNS, so cancellation must
  // reach the gateway without waiting on the usual action lock.
  const cancelOpening = async () => {
    if (!api.setInternetAccess || cancelling) return;
    setCancelling(true);
    try {
      await api.setInternetAccess({ enabled: false });
      const next = await api.webServerStatus?.();
      if (next) applyStatus(next);
    } catch (cause) {
      setError(errorMessage(cause, "Could not cancel the link."));
    } finally {
      setCancelling(false);
    }
  };
  const generate = () =>
    action(async () => {
      const current = generation.current;
      const code = await api.createWebServerCode?.("internet");
      if (code && current === generation.current) {
        setNow(Date.now());
        setShowKey(false);
        setInternetCode(code);
      }
    });
  const active = internet?.state === "listening";
  const starting = opening || internet?.state === "starting";
  const approval = active && internet.approval;
  const decide = (allow: boolean) =>
    action(async () => {
      if (!approval || !api.decideDesktopRequest) throw Error("Request unavailable.");
      const current = generation.current;
      await api.decideDesktopRequest({ id: approval.id, allow });
      const next = await api.webServerStatus?.();
      if (next && generation.current === current) applyStatus(next);
    });
  const pendingKey = active && Boolean(internetCode || internet.keyAvailable);
  return (
    <main className="web-server-page" aria-label={pageDefinitions["web-server"].label}>
      <PageTitle page="web-server" />
      {readOnly ? (
        <p>Another device has control.</p>
      ) : (
        <>
          {statusError && <ErrorNotice message={statusError} />}
          {error && <ErrorNotice message={error} />}
          {status?.canManage && internet && (
            <section className="access-section" aria-label="Internet access">
              <div className="access-heading">
                <h2>
                  <Globe size={24} />
                  Internet access
                </h2>
                {active && (
                  <AppButton
                    className="small destructive ghost"
                    disabled={busy}
                    onClick={() => void manageInternet(false)}
                  >
                    Stop internet access
                  </AppButton>
                )}
              </div>
              {active ? (
                !statusError && (
                  <>
                    <div className="access-status" role="status">
                      <CheckmarkFilled />
                      Link active until {formatDateTime(internet.expiresAt)}
                    </div>
                    {approval && (
                      <section
                        key={approval.id}
                        className="desktop-request"
                        aria-label="Browser access request"
                      >
                        <h3>A browser wants to connect</h3>
                        <p>
                          Allow access to your files and terminal only if this number matches the
                          one on your device.
                        </p>
                        <output className="approval-number" aria-label="Request number">
                          {approval.number}
                        </output>
                        <div className="key-commands">
                          <AppButton
                            variant="secondary"
                            disabled={busy}
                            onClick={() => void decide(false)}
                          >
                            Deny
                          </AppButton>
                          <AppButton
                            variant="primary"
                            disabled={busy}
                            onClick={() => void decide(true)}
                          >
                            Allow
                          </AppButton>
                        </div>
                      </section>
                    )}
                    {internet.emailPairing === "used" && (
                      <p role="status">
                        One browser has paired by email. Other browsers need approval or a key.
                      </p>
                    )}
                    {!approval && internet.emailPairing === "ready" && (
                      <p>
                        Scan the QR code and verify your email. Choose <strong>Take control</strong>{" "}
                        on your device. The first browser can pair without Desktop approval.
                      </p>
                    )}
                    {!approval && !internet.emailPairing && (
                      <p>
                        Scan the QR code. After the email PIN, choose{" "}
                        <strong>Request access</strong> on your device and approve it here.
                      </p>
                    )}
                    <div className="access-pair">
                      <div className="access-fields">
                        <div>
                          <h3>Desktop link</h3>
                          <div className="access-value">
                            <a target="_blank" rel="noopener noreferrer" href={internet.url}>
                              {internet.url}
                            </a>
                            <CopyButton value={internet.url} label="Copy link" disabled={busy} />
                          </div>
                        </div>
                        <div>
                          <div className="access-heading">
                            <h3>Optional access key</h3>
                            <div className="key-commands">
                              {internetCode && (
                                <AccessKeyQR
                                  key={internetCode.code}
                                  code={internetCode.code}
                                  disabled={busy}
                                />
                              )}
                              {pendingKey && (
                                <AppButton
                                  className="small"
                                  disabled={busy}
                                  onClick={() => setReplaceKey(true)}
                                >
                                  Replace key
                                </AppButton>
                              )}
                            </div>
                          </div>
                          {internetCode ? (
                            <div className="access-value">
                              <output aria-label="Internet access key">
                                {showKey ? internetCode.code : "•••• •••• •••• ••••"}
                              </output>
                              <AppButton
                                className="icon-button"
                                aria-label={showKey ? "Hide key" : "Show key"}
                                title={showKey ? "Hide key" : "Show key"}
                                disabled={busy}
                                onClick={() => setShowKey(!showKey)}
                              >
                                {showKey ? <ViewOff /> : <View />}
                              </AppButton>
                              <CopyButton
                                key={internetCode.code}
                                value={internetCode.code}
                                label="Copy key"
                                disabled={busy}
                              />
                            </div>
                          ) : pendingKey ? (
                            <p>Use the key you saved or replace it.</p>
                          ) : (
                            <AppButton
                              className="small"
                              disabled={busy}
                              onClick={() => void generate()}
                            >
                              Generate access key
                            </AppButton>
                          )}
                        </div>
                      </div>
                      <figure>
                        <QRCodeSVG
                          value={internet.url}
                          size={148}
                          marginSize={4}
                          level="M"
                          title="Desktop link QR code"
                        />
                        <figcaption>Scan to connect</figcaption>
                      </figure>
                    </div>
                    {replaceKey && pendingKey && (
                      <Modal
                        busy={busy}
                        size="sm"
                        title="Replace access key?"
                        onClose={() => setReplaceKey(false)}
                        footer={
                          <>
                            <AppButton variant="secondary" onClick={() => setReplaceKey(false)}>
                              Cancel
                            </AppButton>
                            <AppButton
                              className="destructive"
                              onClick={() => {
                                setReplaceKey(false);
                                void generate();
                              }}
                            >
                              Replace key
                            </AppButton>
                          </>
                        }
                      >
                        The current key will stop working. The Desktop link will stay active.
                      </Modal>
                    )}
                  </>
                )
              ) : starting ? (
                <div className="access-heading">
                  <InlineLoading
                    description={
                      cancelling
                        ? "Cancelling…"
                        : `Checking the Cloudflare link. This can take up to ${GATEWAY_LIMITS.desktopLinkStartupMs / 60_000} minutes.`
                    }
                  />
                  <AppButton
                    variant="secondary"
                    disabled={cancelling}
                    onClick={() => void cancelOpening()}
                  >
                    Cancel link setup
                  </AppButton>
                </div>
              ) : (
                !statusError && (
                  <>
                    {internet.state === "unavailable" && !error && (
                      <ErrorNotice message={internet.error} />
                    )}
                    <Checkbox
                      labelText="Let the first browser pair with just the email PIN"
                      checked={pairByEmail}
                      disabled={busy || cancelling}
                      onChange={(event) => setPairByEmail(event.target.checked)}
                    />
                    {pairByEmail && (
                      <p>
                        Anyone who can open the link and verify this email can access your files and
                        terminal. Only the first browser skips Desktop approval.
                      </p>
                    )}
                    <form
                      className="web-server-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void manageInternet(true);
                      }}
                    >
                      <TextInput
                        size="lg"
                        type="email"
                        required
                        maxLength={254}
                        labelText="Your email address"
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                      />
                      <AppButton
                        type="submit"
                        variant="primary"
                        disabled={!email.trim() || busy || cancelling}
                      >
                        Start secure link
                      </AppButton>
                    </form>
                    <p>
                      Control this computer from another device for up to 12 hours. Cloudflare will
                      email you a PIN. Only connect a device you trust with your files and terminal.
                    </p>
                  </>
                )
              )}
              <details className="access-help">
                <summary>
                  How to connect another device
                  <ChevronDown />
                </summary>
                <ol>
                  {!active && <li>Enter your email and start a secure link.</li>}
                  <li>Scan the QR code or open the link on your other device.</li>
                  <li>Enter the email PIN in the same tab.</li>
                  {(active ? internet.emailPairing !== "ready" : !pairByEmail) && (
                    <li>
                      Choose <strong>Request access</strong>. Compare the numbers. If they match,
                      choose <strong>Allow</strong> here within one minute.
                    </li>
                  )}
                  <li>
                    On the other device, choose <strong>Take control</strong>. Keep that tab open.
                  </li>
                </ol>
                <p>
                  Away from Desktop? Save the link and a one-time key separately before you leave.
                  Choose <strong>Use an access key instead</strong> after the PIN.
                </p>
                <p>
                  Keep this computer awake and Code60 running. Cloudflare handles HTTPS traffic.
                </p>
              </details>
            </section>
          )}
          <section className="access-section" aria-label="LAN access">
            <div className="access-heading">
              <h2>
                <Wifi size={24} />
                Local network
              </h2>
              <CarbonSwitch
                labelText="Allow local access"
                checked={status?.enabled ?? false}
                disabled={busy || !!statusError || !status?.canManage}
                onChange={(checked) => void change(checked)}
              />
            </div>
            <div className="access-lan-status">
              <p
                className={status?.state === "disabled" && !statusError ? "sr-only" : undefined}
                role="status"
              >
                {statusError
                  ? "Status unknown"
                  : !status
                    ? "Loading…"
                    : {
                        disabled: "Off",
                        starting: "Starting…",
                        listening: "Listening",
                        stopping: "Stopping…",
                        unavailable: "Unavailable",
                      }[status.state]}
              </p>
              <p>Code60 doesn’t encrypt local traffic. Use a network you trust.</p>
            </div>
            {!statusError && (
              <>
                {status?.url && (
                  <div className="access-value">
                    <a href={status.url} target="_blank" rel="noopener noreferrer">
                      {status.url}
                    </a>
                    <CopyButton label="Copy link" value={status.url} disabled={busy} />
                  </div>
                )}
                {status?.error && <ErrorNotice message={status.error} />}
                {status?.canManage && status.state === "unavailable" && (
                  <AppButton className="small" disabled={busy} onClick={() => void change(true)}>
                    Retry
                  </AppButton>
                )}
                {status?.state === "listening" && status.canManage && (
                  <div className="web-server-pairing">
                    {code && (
                      <>
                        <output aria-label="LAN pairing code">{code.code}</output>
                        <span>
                          Expires in {Math.max(0, Math.ceil((code.expiresAt - now) / 1000))} seconds
                        </span>
                        <CopyButton value={code.code} label="Copy code" disabled={busy} />
                      </>
                    )}
                    <AppButton
                      className="small"
                      disabled={busy}
                      onClick={() => void action(newCode)}
                    >
                      {code ? "New code" : "Generate pairing code"}
                    </AppButton>
                  </div>
                )}
                {status && !status.canManage && (
                  <p>Manage access on the computer running Code60.</p>
                )}
                {status?.canManage &&
                  (deviceError ? (
                    <ErrorNotice message={deviceError} />
                  ) : (
                    devices &&
                    (status.enabled || devices.error || devices.devices.length > 0) && (
                      <PairedDevices
                        devices={devices}
                        busy={busy}
                        onForget={(request) => void forget(request)}
                      />
                    )
                  ))}
                {status?.canManage && status.enabled && (
                  <details className="access-help">
                    <summary>
                      How local pairing works
                      <ChevronDown />
                    </summary>
                    <p>
                      Open the local link on another device and enter the pairing code. Code60
                      remembers the browser at this address for 30 days after each visit.
                    </p>
                    <p>
                      If the address or port changes, pair again. Choose <strong>Forget</strong> to
                      disconnect a device.
                    </p>
                  </details>
                )}
              </>
            )}
          </section>
          {status?.canManage && <AwsLaunch />}
          {status?.canManage && (
            <section className="access-section" aria-label="Connect to a server">
              <h2>
                <Cloud size={24} />
                Connect to a server
              </h2>
              <form
                className="web-server-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const origin = serverOrigin(serverAddress);
                  if (!origin) {
                    setAddressError(
                      "Enter only the HTTPS server address, such as https://code60.example.org.",
                    );
                    return;
                  }
                  window.open(origin, "_blank", "noopener,noreferrer");
                }}
              >
                <TextInput
                  size="lg"
                  type="url"
                  labelText="Server address"
                  placeholder="https://code60.example.org"
                  required
                  value={serverAddress}
                  invalid={!!addressError}
                  invalidText={addressError}
                  onChange={(e) => {
                    setAddressError("");
                    setServerAddress(e.target.value);
                  }}
                />
                <AppButton type="submit" variant="secondary" disabled={!serverAddress.trim()}>
                  Connect
                </AppButton>
              </form>
            </section>
          )}
        </>
      )}
    </main>
  );
}
