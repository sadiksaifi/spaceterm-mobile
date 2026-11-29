import { AlertDialog, Button, OutlinedButton, Text } from "@expo/ui/jetpack-compose";
import { verticalScroll } from "@expo/ui/jetpack-compose/modifiers";

/**
 * A dialog that asks before an action: an outlined Cancel and a filled action button. Material
 * keeps the action in the primary color, even when it removes something. Without `cancel`, it
 * tells something and its one button, such as OK, closes it. `enabled` false holds the action
 * until it can run. `titleLines` bounds a title that carries a name of any length. The body
 * scrolls once the dialog runs out of height, as at the largest text sizes, so it and both
 * buttons stay reachable.
 */
export function ConfirmDialog({
  title,
  titleLines,
  body,
  cancel,
  action,
  enabled = true,
  onCancel,
  onConfirm,
}: {
  title: string;
  titleLines?: number;
  body?: string | null;
  cancel?: string;
  action: string;
  enabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog onDismissRequest={onCancel}>
      <AlertDialog.Title>
        <Text
          style={{ typography: "headlineSmall" }}
          maxLines={titleLines}
          overflow={titleLines === undefined ? undefined : "ellipsis"}
        >
          {title}
        </Text>
      </AlertDialog.Title>
      {body != null && (
        <AlertDialog.Text>
          <Text style={{ typography: "bodyMedium" }} modifiers={[verticalScroll()]}>
            {body}
          </Text>
        </AlertDialog.Text>
      )}
      {cancel !== undefined && (
        <AlertDialog.DismissButton>
          <OutlinedButton onClick={onCancel}>
            <Text>{cancel}</Text>
          </OutlinedButton>
        </AlertDialog.DismissButton>
      )}
      <AlertDialog.ConfirmButton>
        <Button enabled={enabled} onClick={onConfirm}>
          <Text>{action}</Text>
        </Button>
      </AlertDialog.ConfirmButton>
    </AlertDialog>
  );
}
