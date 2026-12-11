// For a result whose text checks failed: each wrong text, as expected and as
// the picture draws it, enlarged.

import { useEffect, useState } from "react";
import { Alert, Box, Button, Dialog, Typography } from "@mui/material";
import type { TextLocation } from "../shared/runModel";
import { api } from "./api";
import { cropBackground, textProblems, type Output } from "./reviewInputs";

/** The height that each enlarged crop is shown at, unless the window is too narrow. */
const CROP_HEIGHT = 140;

export const TextCompare = ({
  runId,
  output,
  onClose,
}: {
  runId: string;
  output: Output;
  onClose: () => void;
}) => {
  const problems = textProblems(output.score);
  const [locations, setLocations] = useState<TextLocation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picture = output.images[0]?.url;
  const result = output.run?.results?.find((r) => r.role === "result") ?? output.run?.results?.[0];
  const finds = JSON.stringify(problems.map((p) => p.find));

  useEffect(() => {
    api
      .locateTexts(runId, output.folder, JSON.parse(finds) as string[])
      .then((data) => setLocations(data.locations))
      .catch((e: Error) => setError(e.message));
  }, [runId, output.folder, finds]);

  return (
    <Dialog open onClose={onClose} maxWidth="lg" fullWidth data-testid="text-compare">
      <Box sx={{ p: 3, display: "flex", flexDirection: "column", gap: 3 }}>
        <Typography sx={{ fontSize: 17, fontWeight: 600 }}>
          The text that failed its checks
        </Typography>
        {error && <Alert severity="error">Could not find the text in the picture: {error}</Alert>}
        {!locations && !error && (
          <Typography color="text.secondary">Finding the text in the picture…</Typography>
        )}
        {problems.map((p, i) => {
          const at = locations?.[i];
          return (
            <Box key={i} data-testid="text-compare-item">
              <Typography variant="caption" color="text.secondary">
                Expected
              </Typography>
              <Typography sx={{ fontSize: 34, lineHeight: 1.4, mb: 1.5 }}>
                {p.expected ?? (
                  <Box component="span" sx={{ fontSize: 18, color: "text.secondary" }}>
                    Nothing; this text should be gone: {p.find}
                  </Box>
                )}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Drawn
                {at?.drawn
                  ? `, which reads "${at.drawn}"`
                  : p.readAs
                    ? `, read as "${p.readAs}"`
                    : ""}
              </Typography>
              {at?.box && picture && result ? (
                <Box
                  data-testid="text-compare-crop"
                  sx={(() => {
                    const crop = cropBackground(at.box, result.width, result.height);
                    return {
                      // Its shape comes from the width, so a crop too wide for
                      // the window shrinks whole rather than stretching.
                      width: `min(100%, ${CROP_HEIGHT * crop.aspectRatio}px)`,
                      aspectRatio: String(crop.aspectRatio),
                      borderRadius: 1,
                      backgroundImage: `url("${picture}")`,
                      backgroundRepeat: "no-repeat",
                      backgroundSize: crop.backgroundSize,
                      backgroundPosition: crop.backgroundPosition,
                    };
                  })()}
                />
              ) : (
                locations && (
                  <Typography color="text.secondary">
                    The picture has nothing like this text.
                  </Typography>
                )
              )}
            </Box>
          );
        })}
        <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
          <Button onClick={onClose}>Close</Button>
        </Box>
      </Box>
    </Dialog>
  );
};
