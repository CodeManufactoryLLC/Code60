import { useEffect, useRef, useState } from "react";
import type { AgentSetupSnapshot } from "../bridge/index.js";
import { AnchoredMenu } from "./anchored-menu.js";
import { Button as AppButton } from "./carbon/button.js";
import { Icon } from "./icons.js";
import { Modal } from "./modal.js";
import { type ProviderManagement, providerActionReasons } from "./provider-management.js";

export function ProviderMenu({
  provider,
  name,
  setup,
  management,
  active = true,
}: {
  provider: string;
  name: string;
  setup: AgentSetupSnapshot | undefined;
  management: ProviderManagement;
  active?: boolean;
}) {
  const [position, setPosition] = useState<{ x: number; y: number }>();
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const connected = setup?.enabled.includes(provider);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Close a popup when its owner, visibility or pending state changes.
  useEffect(() => {
    setPosition(undefined);
  }, [active, connected, provider, management.pending]);
  const reasons = providerActionReasons(setup, provider, management.pending);
  return (
    <>
      <AppButton
        ref={trigger}
        type="button"
        className="icon-button"
        aria-label={`More actions for ${name}`}
        data-tooltip="Actions"
        aria-haspopup="menu"
        aria-expanded={Boolean(position)}
        aria-disabled={management.pending || undefined}
        onClick={(event) => {
          if (management.pending) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          setPosition(position ? undefined : { x: bounds.right, y: bounds.bottom });
        }}
      >
        <Icon name="overflow-menu--horizontal" />
      </AppButton>
      {position && active && connected && (
        <AnchoredMenu
          className="provider-dropdown"
          anchor={trigger.current}
          {...position}
          label={`${name} actions`}
          onClose={() => setPosition(undefined)}
          items={[
            // The built-in Code60 Agent's OpenRouter key has its own row on the Providers page.
            ...(provider === "code60"
              ? []
              : [
                  {
                    label: "Sign in again",
                    disabled: Boolean(reasons.signIn),
                    reason: reasons.signIn ?? undefined,
                    run: () => management.signIn(provider),
                  },
                ]),
            {
              label: "Set as Primary",
              disabled: Boolean(reasons.primary),
              reason: reasons.primary ?? undefined,
              run: () => void management.act({ type: "set-primary", provider }),
            },
            {
              label: "Disconnect",
              danger: true,
              disabled: Boolean(reasons.disconnect),
              reason: reasons.disconnect ?? undefined,
              run: () => setConfirmDisconnect(true),
            },
          ]}
        />
      )}
      {confirmDisconnect && (
        <Modal
          size="sm"
          title={`Disconnect ${name}?`}
          busy={management.pending}
          onClose={() => setConfirmDisconnect(false)}
          footer={
            <>
              <AppButton
                variant="secondary"
                type="button"
                disabled={management.pending}
                onClick={() => setConfirmDisconnect(false)}
              >
                Cancel
              </AppButton>
              <AppButton
                className="destructive"
                type="button"
                disabled={management.pending}
                onClick={() => {
                  setConfirmDisconnect(false);
                  void management.act({ type: "disconnect", provider });
                }}
              >
                Disconnect
              </AppButton>
            </>
          }
        >
          <p>Disconnect {name} from Code60?</p>
          {setup?.enabled.length === 1 && (
            <p>
              {name} is your only provider. Code60 will have no agent until you reconnect one with
              Add Provider. Your saved key and chat history are kept.
            </p>
          )}
        </Modal>
      )}
    </>
  );
}
