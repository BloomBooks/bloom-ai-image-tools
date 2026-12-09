// The colour and icon that mark each category in the case list and the editor.

import BadgeOutlinedIcon from "@mui/icons-material/BadgeOutlined";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import BrushOutlinedIcon from "@mui/icons-material/BrushOutlined";
import HighQualityOutlinedIcon from "@mui/icons-material/HighQualityOutlined";
import TextFieldsOutlinedIcon from "@mui/icons-material/TextFieldsOutlined";
import TranslateOutlinedIcon from "@mui/icons-material/TranslateOutlined";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import type { SvgIconComponent } from "@mui/icons-material";
import { Box } from "@mui/material";
import { fixtureUrl } from "./api";

const STYLES: Record<string, { color: string; Icon: SvgIconComponent }> = {
  create: { color: "#f3aa18", Icon: AutoAwesomeOutlinedIcon },
  edit: { color: "#3cc8c0", Icon: BrushOutlinedIcon },
  text: { color: "#7fb3f0", Icon: TextFieldsOutlinedIcon },
  cast: { color: "#9bd36a", Icon: BadgeOutlinedIcon },
  "improve-quality": { color: "#c99ac1", Icon: HighQualityOutlinedIcon },
  localize: { color: "#f2876b", Icon: TranslateOutlinedIcon },
};

export const categoryStyle = (category: string) =>
  STYLES[category] ?? { color: "#9a9a9a", Icon: HelpOutlineIcon };

/** The picture that stands for a case: its image to edit, else its first reference, else its ground truth. */
export const caseCoverImage = (c: {
  image?: string;
  references?: string[];
  groundTruth?: string;
}) => c.image ?? c.references?.[0] ?? c.groundTruth;

/** A grey checkerboard behind images, so transparent and white-edged pictures still read as pictures. */
export const checkerboard = {
  backgroundColor: "#1d1f22",
  backgroundImage:
    "linear-gradient(45deg, #26292d 25%, transparent 25%, transparent 75%, #26292d 75%), linear-gradient(45deg, #26292d 25%, transparent 25%, transparent 75%, #26292d 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 8px 8px",
};

/** A small picture of the case, or its category's icon when it has no image. */
export const CaseThumb = ({
  c,
  size = 40,
}: {
  c: { category: string; image?: string; references?: string[]; groundTruth?: string };
  size?: number;
}) => {
  const cover = caseCoverImage(c);
  const { color, Icon } = categoryStyle(c.category);
  return (
    <Box
      sx={{
        ...checkerboard,
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: 1,
        overflow: "hidden",
        display: "grid",
        placeItems: "center",
        ...(cover ? {} : { background: `${color}1f` }),
      }}
    >
      {cover ? (
        <Box
          component="img"
          src={fixtureUrl(cover)}
          loading="lazy"
          alt=""
          sx={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
        />
      ) : (
        <Icon sx={{ fontSize: 20, color }} />
      )}
    </Box>
  );
};
