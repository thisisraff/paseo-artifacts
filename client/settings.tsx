import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import { creating } from "../shared/settings";

export function CreatingSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(creating);
  const style = { color: theme.colors.foreground };
  return (
    <SettingsSection title="Chats">
      {settings.status === "loading" ? (
        <Text style={style}>Loading settings…</Text>
      ) : settings.status === "ready" ? (
        <SettingsCard>
          <SettingsSwitch
            label="Create artifacts automatically when a chat clearly asks for one"
            hint="When this is off, agents offer first and make an artifact only after you say yes."
            value={settings.values.automatic}
            disabled={settings.saving}
            error={settings.saveError && "Couldn’t save your choice. Check that this host is connected and its disk is writable, then try again."}
            onValueChange={(automatic) => void settings.save({ ...settings.values, automatic }, settings.revision)}
          />
          <SettingsSwitch
            label="Show the Artifact button in chats"
            hint="It opens the chat’s latest artifact, or starts a new one. You can always ask in the chat instead."
            value={settings.values.pill}
            disabled={settings.saving}
            onValueChange={(pill) => void settings.save({ ...settings.values, pill }, settings.revision)}
          />
        </SettingsCard>
      ) : (
        <>
          <Text accessibilityRole="alert" style={style}>
            {settings.status === "invalid"
              ? "This setting’s saved file can’t be read. Until you reset it, agents ask before making an artifact."
              : "Couldn’t load this setting. Check that this host is connected, then reload."}
          </Text>
          <SettingsCard>
            <SettingsAction label="Try again" actionLabel="Reload" onPress={() => void settings.reload()} />
            {settings.status === "invalid" && (
              <SettingsAction label="Restore the default" actionLabel="Reset" onPress={() => void settings.reset()} />
            )}
          </SettingsCard>
        </>
      )}
    </SettingsSection>
  );
}
