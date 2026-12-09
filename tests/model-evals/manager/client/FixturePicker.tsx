// Choosing an image for a case: an existing fixture, or a new upload saved
// under fixtures/.

import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from "@mui/material";
import ContentPasteIcon from "@mui/icons-material/ContentPaste";
import { api, ApiError, fixtureUrl, type FixtureConflict } from "./api";
import { imageFromPaste } from "../shared/pastedImage";

export const Thumb = ({
  src,
  size = 96,
  onClick,
  title,
  missing,
}: {
  src: string;
  size?: number;
  onClick?: () => void;
  title?: string;
  missing?: boolean;
}) => (
  <Box
    component="img"
    src={src}
    title={title}
    onClick={onClick}
    loading="lazy"
    sx={{
      width: size,
      height: size,
      objectFit: "contain",
      background: "#111",
      borderRadius: 1,
      cursor: onClick ? "pointer" : undefined,
      outline: missing ? "2px solid #d65649" : undefined,
      display: "block",
    }}
  />
);

const readAsBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve((typeof reader.result === "string" ? reader.result : "").replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file."));
    reader.readAsDataURL(file);
  });

const stem = (name: string) => name.replace(/\.[^.]+$/, "");

interface UploadState {
  file: File;
  previewUrl: string;
  name: string;
  conflict: FixtureConflict | null;
  error: string | null;
  busy: boolean;
}

export const FixturePicker = ({
  open,
  title,
  onClose,
  onPick,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  onPick: (path: string) => void;
}) => {
  const [fixtures, setFixtures] = useState<{ path: string; usedBy: string[] }[]>([]);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [upload, setUpload] = useState<UploadState | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setUpload(null);
    api
      .getFixtures()
      .then((data) => setFixtures(data.fixtures))
      .catch((e: Error) => setError(e.message));
  }, [open]);

  const startUpload = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    // A second image (pasted or dropped onto the form) replaces the first.
    setUpload((previous) => {
      if (previous) URL.revokeObjectURL(previous.previewUrl);
      return {
        file,
        previewUrl: URL.createObjectURL(file),
        name: stem(file.name),
        conflict: null,
        error: null,
        busy: false,
      };
    });
  };

  /** The Paste button: reads the clipboard through the async Clipboard API. */
  const pasteFromClipboard = async () => {
    try {
      const clipboardItems = await navigator.clipboard.read();
      const items = [];
      for (const clip of clipboardItems)
        for (const type of clip.types.filter((t) => t.startsWith("image/"))) {
          const blob = await clip.getType(type);
          items.push({ kind: "file", type, getAsFile: () => new File([blob], "image", { type }) });
        }
      const found = await imageFromPaste(items, new Date());
      if (!found) setError("The clipboard holds no image. Copy one, then press Paste.");
      else if ("error" in found) setError(found.error);
      else startUpload(found.file);
    } catch (e) {
      setError(`Could not read the clipboard: ${(e as Error).message}`);
    }
  };

  // Ctrl+V anywhere in the open dialog takes an image from the clipboard.
  // A paste with no image in it (text into the filter, say) is left alone.
  useEffect(() => {
    if (!open) return;
    const onPaste = (event: ClipboardEvent) => {
      const items = [...(event.clipboardData?.items ?? [])];
      if (!items.some((i) => i.kind === "file" && i.type.startsWith("image/"))) return;
      // Decided before the await, while the event can still be cancelled.
      event.preventDefault();
      void imageFromPaste(items, new Date()).then((found) => {
        if (!found) return;
        if ("error" in found) setError(found.error);
        else startUpload(found.file);
      });
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [open]);

  const send = async (overwrite: boolean, name?: string) => {
    if (!upload) return;
    setUpload({ ...upload, busy: true, error: null });
    try {
      const result = await api.uploadFixture({
        fileName: upload.file.name,
        desiredName: name ?? upload.name,
        dataBase64: await readAsBase64(upload.file),
        overwrite,
      });
      URL.revokeObjectURL(upload.previewUrl);
      setUpload(null);
      onPick(result.path);
    } catch (e) {
      const conflict =
        e instanceof ApiError ? (e.body.conflict as FixtureConflict | undefined) : undefined;
      setUpload({
        ...upload,
        busy: false,
        conflict: conflict ?? null,
        error: conflict ? null : (e as Error).message,
      });
    }
  };

  const shown = fixtures.filter((f) => f.path.toLowerCase().includes(filter.toLowerCase()));

  return (
    <Dialog open={open} onClose={onClose} maxWidth={upload ? "sm" : "md"} fullWidth>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error">{error}</Alert>}
        {upload ? (
          <Box
            sx={{ display: "flex", gap: 3 }}
            data-testid="upload-form"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              startUpload(e.dataTransfer.files?.[0]);
            }}
          >
            <Thumb src={upload.previewUrl} size={240} />
            <Box sx={{ flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
              <Typography variant="body2" color="text.secondary">
                {upload.file.name}, {(upload.file.size / 1024).toFixed(0)} KB
              </Typography>
              <TextField
                label="Save as"
                helperText="Under fixtures/. A subfolder is fine, e.g. app/my-page."
                value={upload.name}
                onChange={(e) => setUpload({ ...upload, name: e.target.value, conflict: null })}
                onKeyDown={(e) => {
                  // Enter saves, as the Save image button would, and only when it could.
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  if (!upload.busy && !upload.conflict) void send(false);
                }}
                autoFocus
                size="small"
                inputProps={{ "data-testid": "upload-name" }}
              />
              {upload.error && <Alert severity="error">{upload.error}</Alert>}
              {upload.conflict && (
                <Alert severity="warning" data-testid="upload-conflict">
                  A different image is already saved as {upload.conflict.path}
                  {upload.conflict.usedBy.length
                    ? `, and these cases use it: ${upload.conflict.usedBy.join(", ")}.`
                    : ", though no case uses it."}
                  <Box sx={{ mt: 1, display: "flex", gap: 1 }}>
                    <Button
                      variant="contained"
                      size="small"
                      disabled={upload.busy}
                      onClick={() => void send(false, upload.conflict!.suggestedPath)}
                    >
                      Save as {upload.conflict.suggestedPath}
                    </Button>
                    <Button
                      color="warning"
                      size="small"
                      disabled={upload.busy}
                      onClick={() => void send(true)}
                    >
                      Replace it{upload.conflict.usedBy.length ? " for every case" : ""}
                    </Button>
                  </Box>
                </Alert>
              )}
            </Box>
          </Box>
        ) : (
          <>
            <Box sx={{ display: "flex", gap: 2, mb: 2, alignItems: "center" }}>
              <Button
                variant="contained"
                onClick={() => input.current?.click()}
                data-testid="upload-button"
              >
                Upload a new image…
              </Button>
              <Button
                variant="outlined"
                startIcon={<ContentPasteIcon />}
                onClick={() => void pasteFromClipboard()}
                data-testid="paste-button"
              >
                Paste
              </Button>
              <input
                ref={input}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                hidden
                data-testid="upload-input"
                onChange={(e) => {
                  startUpload(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <TextField
                size="small"
                placeholder="Filter"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              <Typography variant="caption" color="text.secondary">
                or drop an image file anywhere in this box, or press Ctrl+V
              </Typography>
            </Box>
            <Box
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                startUpload(e.dataTransfer.files?.[0]);
              }}
              sx={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
                gap: 2,
              }}
            >
              {shown.map((f) => (
                <Box
                  key={f.path}
                  onClick={() => onPick(f.path)}
                  data-testid={`fixture-${f.path}`}
                  sx={{
                    cursor: "pointer",
                    p: 1,
                    borderRadius: 1,
                    "&:hover": { background: "rgba(255,255,255,0.06)" },
                  }}
                >
                  <Thumb src={fixtureUrl(f.path)} size={134} />
                  <Typography variant="caption" sx={{ display: "block", wordBreak: "break-all" }}>
                    {f.path.replace(/^fixtures\//, "")}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                    {f.usedBy.length ? `used by ${f.usedBy.length}` : "unused"}
                  </Typography>
                </Box>
              ))}
            </Box>
          </>
        )}
      </DialogContent>
      <DialogActions>
        {upload ? (
          <>
            <Button onClick={() => setUpload(null)}>Back</Button>
            <Button
              variant="contained"
              disabled={upload.busy || !!upload.conflict}
              onClick={() => void send(false)}
              data-testid="upload-save"
              sx={{
                // The theme draws a disabled filled button in the dialog's own colour.
                "&.Mui-disabled": {
                  color: "rgba(255,255,255,0.45)",
                  background: "rgba(255,255,255,0.1)",
                },
              }}
            >
              {upload.busy ? "Saving…" : "Save image"}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Cancel</Button>
        )}
      </DialogActions>
    </Dialog>
  );
};
