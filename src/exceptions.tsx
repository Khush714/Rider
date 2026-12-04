import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Banner, Btn, Card, Field } from "./ui";
import { c, t } from "./theme";

export type ExceptionField = {
  key: string;
  label: string;
  placeholder?: string;
  keyboardType?: "default" | "number-pad";
  options?: string[];
};

export function ExceptionForm({
  title,
  description,
  fields,
  submitLabel,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  title: string;
  description?: string;
  fields: ExceptionField[];
  submitLabel: string;
  busy?: boolean;
  error?: string;
  onSubmit: (values: Record<string, string>) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const set = (key: string) => (value: string) => setValues((v) => ({ ...v, [key]: value }));

  return (
    <Card tone="warn">
      <Text style={t.h2}>{title}</Text>
      {!!description && <Text style={t.sub}>{description}</Text>}
      {!!error && <Banner tone="bad" text={error} />}
      {fields.map((f) => (
        <View key={f.key} style={{ gap: 6 }}>
          <Text style={t.body}>{f.label}</Text>
          {!!f.options && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {f.options.map((option) => {
                const selected = values[f.key] === option;
                return (
                  <Pressable
                    key={option}
                    accessibilityRole="button"
                    onPress={() => set(f.key)(option)}
                    style={{
                      minHeight: 44,
                      justifyContent: "center",
                      paddingHorizontal: 14,
                      borderRadius: 999,
                      borderWidth: 1.5,
                      borderColor: selected ? c.chili : c.line,
                      backgroundColor: selected ? c.chili : c.card,
                    }}
                  >
                    <Text style={{ color: selected ? "#fff" : c.ink, fontWeight: "700" }}>{option}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          <Field
            placeholder={f.placeholder}
            keyboardType={f.keyboardType}
            value={values[f.key] ?? ""}
            onChangeText={set(f.key)}
          />
        </View>
      ))}
      <Btn busy={busy} label={submitLabel} onPress={() => onSubmit(values)} />
      <Btn kind="ghost" disabled={busy} label="Cancel" onPress={onCancel} />
    </Card>
  );
}
