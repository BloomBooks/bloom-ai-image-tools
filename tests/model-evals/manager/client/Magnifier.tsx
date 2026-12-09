// A picture that shows a round, greatly magnified view of the spot under the
// mouse while the mouse is over it.

import { useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { Box, type SxProps, type Theme } from "@mui/material";
import { checkerboard } from "./categoryStyle";

/** The magnified circle's diameter, in CSS pixels. */
export const LOUPE_SIZE = 300;
/** The least magnification over the picture as drawn on the page. */
export const MIN_MAGNIFICATION = 4;

export interface LoupeView {
  /** How many times larger than the picture as drawn on the page. */
  magnification: number;
  backgroundWidth: number;
  backgroundHeight: number;
  backgroundX: number;
  backgroundY: number;
}

/**
 * Where the magnified picture sits inside the circle, for a mouse at
 * (pointerX, pointerY) over an image drawn with `object-fit: contain` in `box`.
 * Returns null when the mouse is over the empty margin beside the picture.
 * The magnification shows the picture's own pixels at least one to one, and is
 * never less than MIN_MAGNIFICATION.
 */
export const loupeView = (
  box: { left: number; top: number; width: number; height: number },
  natural: { width: number; height: number },
  pointerX: number,
  pointerY: number,
  loupeSize = LOUPE_SIZE,
): LoupeView | null => {
  if (!natural.width || !natural.height || !box.width || !box.height) return null;
  const scale = Math.min(box.width / natural.width, box.height / natural.height);
  const drawnWidth = natural.width * scale;
  const drawnHeight = natural.height * scale;
  const x = pointerX - (box.left + (box.width - drawnWidth) / 2);
  const y = pointerY - (box.top + (box.height - drawnHeight) / 2);
  if (x < 0 || y < 0 || x > drawnWidth || y > drawnHeight) return null;
  const magnification = Math.max(MIN_MAGNIFICATION, 1 / scale);
  return {
    magnification,
    backgroundWidth: drawnWidth * magnification,
    backgroundHeight: drawnHeight * magnification,
    backgroundX: loupeSize / 2 - x * magnification,
    backgroundY: loupeSize / 2 - y * magnification,
  };
};

export const MagnifiedImage = ({
  src,
  alt,
  sx,
}: {
  src: string;
  alt: string;
  sx?: SxProps<Theme>;
}) => {
  const [loupe, setLoupe] = useState<(LoupeView & { x: number; y: number }) | null>(null);

  const follow = (event: MouseEvent<HTMLImageElement>) => {
    const img = event.currentTarget;
    const view = loupeView(
      img.getBoundingClientRect(),
      { width: img.naturalWidth, height: img.naturalHeight },
      event.clientX,
      event.clientY,
    );
    setLoupe(view && { ...view, x: event.clientX, y: event.clientY });
  };

  return (
    <>
      <Box
        component="img"
        src={src}
        alt={alt}
        loading="lazy"
        onMouseMove={follow}
        onMouseLeave={() => setLoupe(null)}
        sx={[{ cursor: loupe ? "none" : "default" }, ...(Array.isArray(sx) ? sx : [sx])]}
      />
      {loupe &&
        // On the body, so that a parent's overflow: hidden cannot clip it.
        createPortal(
          <Box
            data-testid="magnifier"
            sx={{
              position: "fixed",
              left: loupe.x - LOUPE_SIZE / 2,
              top: loupe.y - LOUPE_SIZE / 2,
              width: LOUPE_SIZE,
              height: LOUPE_SIZE,
              borderRadius: "50%",
              pointerEvents: "none",
              zIndex: 2000,
              overflow: "hidden",
              boxShadow: "0 0 0 2px rgba(255,255,255,0.85), 0 12px 32px rgba(0,0,0,0.6)",
              ...checkerboard,
            }}
          >
            <Box
              sx={{
                position: "absolute",
                inset: 0,
                backgroundImage: `url("${src}")`,
                backgroundRepeat: "no-repeat",
                backgroundSize: `${loupe.backgroundWidth}px ${loupe.backgroundHeight}px`,
                backgroundPosition: `${loupe.backgroundX}px ${loupe.backgroundY}px`,
                // Past one to one, show the picture's real pixels instead of a blur.
                imageRendering: "pixelated",
              }}
            />
            <Box
              sx={{
                position: "absolute",
                bottom: 18,
                left: "50%",
                transform: "translateX(-50%)",
                px: 0.75,
                borderRadius: 1,
                fontSize: 11,
                color: "#fff",
                background: "rgba(0,0,0,0.6)",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {loupe.magnification.toFixed(loupe.magnification < 10 ? 1 : 0)}×
            </Box>
          </Box>,
          document.body,
        )}
    </>
  );
};
