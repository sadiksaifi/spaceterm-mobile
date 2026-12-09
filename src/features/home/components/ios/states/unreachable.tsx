import { ProgressView } from "@expo/ui/swift-ui";
import { accessibilityLabel, controlSize, padding } from "@expo/ui/swift-ui/modifiers";

import { secondary } from "@/shared/ui/ios/modifiers";
import { ActionButton, StateBody, StateIcon, StateTitle } from "@/shared/ui/ios/state";

import { unreachableControls, type HomeActions } from "../../../actions";
import type { HomeView } from "../../../model";
import { text, unreachableText } from "../../../text";
import { Centered, StateActions } from "./layout";

export function Unreachable({
  view,
  actions,
  extra = null,
}: {
  view: Extract<HomeView, { kind: "unreachable" }>;
  actions: HomeActions;
  /** One more action, as the Cancel of an upload this state covers. */
  extra?: { label: string; onPress: () => void } | null;
}) {
  const { title, body } = unreachableText(view.state, view.machine?.name ?? null);
  const reconnecting = view.state === "reconnecting";
  const { tryAgain, machineSettings } = unreachableControls(view, actions);

  return (
    <Centered>
      {reconnecting ? (
        <ProgressView
          modifiers={[
            controlSize("large"),
            secondary,
            padding({ bottom: 16 }),
            accessibilityLabel(text.loading),
          ]}
        />
      ) : (
        <StateIcon systemName="desktopcomputer.trianglebadge.exclamationmark" />
      )}
      <StateTitle>{title}</StateTitle>
      {body !== undefined && <StateBody>{body}</StateBody>}
      <StateActions top={reconnecting ? 24 : 20}>
        {tryAgain && <ActionButton label={text.tryAgain} onPress={tryAgain.onPress} prominent />}
        <ActionButton label={text.machineSettings} onPress={machineSettings.onPress} />
        {extra !== null && <ActionButton label={extra.label} onPress={extra.onPress} />}
      </StateActions>
    </Centered>
  );
}
