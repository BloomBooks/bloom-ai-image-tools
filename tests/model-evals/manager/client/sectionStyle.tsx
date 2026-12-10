// The icon that marks each section of the app's tool list in the case list,
// and the one colour that the list and the editor use for every section.

import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import ExtensionOutlinedIcon from "@mui/icons-material/ExtensionOutlined";
import HighQualityOutlinedIcon from "@mui/icons-material/HighQualityOutlined";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
import TextFieldsOutlinedIcon from "@mui/icons-material/TextFieldsOutlined";
import TranslateOutlinedIcon from "@mui/icons-material/TranslateOutlined";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import type { SvgIconComponent } from "@mui/icons-material";
import { Box } from "@mui/material";
import { TOOLS } from "../../../../components/tools/tools-registry";
import type { ToolSection } from "../shared/caseModel";
import { fixtureUrl } from "./api";

/** The colour of every section's heading, the chosen case and the editor's outlines. */
export const LIST_COLOR = "#b8c2cc";

const ICONS: Record<ToolSection, SvgIconComponent> = {
  default: AutoAwesomeOutlinedIcon,
  enhance: HighQualityOutlinedIcon,
  localize: TranslateOutlinedIcon,
  text: TextFieldsOutlinedIcon,
  games: ExtensionOutlinedIcon,
  more: MoreHorizIcon,
};

/** The icon of a section of the app's tool list. */
export const sectionIcon = (section: string): SvgIconComponent =>
  ICONS[section as ToolSection] ?? HelpOutlineIcon;

/** The icon of the section that holds the tool, by tool id. */
export const toolIcon = (toolId: string): SvgIconComponent => {
  const tool = TOOLS.find((t) => t.id === toolId);
  return tool ? sectionIcon(tool.group ?? "default") : HelpOutlineIcon;
};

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

/** A small picture of the case, or its tool's section icon when it has no image. */
export const CaseThumb = ({
  c,
  size = 40,
}: {
  c: { tool: string; image?: string; references?: string[]; groundTruth?: string };
  size?: number;
}) => {
  const cover = caseCoverImage(c);
  const Icon = toolIcon(c.tool);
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
        ...(cover ? {} : { background: `${LIST_COLOR}1f` }),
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
        <Icon sx={{ fontSize: 20, color: LIST_COLOR }} />
      )}
    </Box>
  );
};
