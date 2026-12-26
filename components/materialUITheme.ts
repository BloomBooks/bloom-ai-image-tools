import { useMemo } from "react";
import { createTheme, Theme } from "@mui/material/styles";
import {
  getHighContrastScrollbarStyles,
  theme as appTheme,
  defaultThemeColors,
  deriveBrandColors,
} from "../themes";
import { useBrand } from "../lib/themeBrand";
//import "./bloomWebFonts.less";

export const kBloomToolboxWhite = "#ffffff88"; //See @bloom-toolboxWhite
export const kBloomDisabledOpacity = 0.38;
export const kBloomDisabledText = `rgba(0, 0, 0, ${kBloomDisabledOpacity})`;
export const kPrimary = "#d6bb7b";
export const kPrimaryTextBackground = "#7a6538"; // darker for better contrast
export const kPrimary50Transparent = "#d6bb7b80";
export const kBloomPurple = "#96668f";
export const kTextOnPurple = "#31202eff";
export const kDisabledTextOnPurple = "#724a6aff";
const kDialogTopBottomGray = "#F1F3F4";
const kGreyOnDarkColor = "#988b8b";
export const kBloomGold = "#f3aa18";
export const kErrorColor = "red";
export const kDialogPadding = "10px";
export const kLogBackgroundColor = "#fcfcfc";
export const kBannerGray = "#ebebeb";
export const kMainPanelBackgroundColor = "white";
export const kOptionPanelBackgroundColor = kDialogTopBottomGray;
export const kBloomYellow = "#FEBF00";
export const kPanelBackground = "#2e2e2e";
export const kDarkestBackground = "#1a1a1a";
export const kDisabledControlGray = "#bbb";
export const kMutedTextGray = "gray";
export const kVerticalSpacingBetweenDialogSections = "20px";
export const kBorderRadiusForSpecialBlocks = "3px";
export const kBloomBuff = "#d2d2d2";
export const kWarningColor = "#d65649";
/** Amber: worth knowing before going on, but nothing is wrong. */
export const kCautionColor = "#fbbf24";
/** For the main button of a card or a form; the shape comes from the theme. */
export const kPrimaryButtonStyles = {
  px: 3,
  backgroundColor: appTheme.colors.accent,
  color: appTheme.colors.textOnAccent,
  "&:hover": { backgroundColor: appTheme.colors.accent, opacity: 0.9 },
};
const highContrastScrollbarStyleOverrides = getHighContrastScrollbarStyles("*");
// css we want to apply to each MuiSelect to get the look we like.
export const kSelectCss = `
    background-color: white;
    width: 100%;
    &.MuiOutlinedInput-root {
        border-radius: 0 !important;

        .MuiOutlinedInput-notchedOutline {
            border-width: 1px !important;
            border-color: ${kPrimary} !important; // it usually is anyway, but not before MUI decides to focus it.
        }
    }
    .MuiSelect-select {padding: 7px 11px;}`;

// Should match @UIFontStack in bloomWebFonts.less
export const kUiFontStack = "Roboto, NotoSans, sans-serif";

export const kDefaultLanguageFontStack = "Andika, sans-serif";

// the value that gets us to the 4.5 AA ratio depends on the background.
// So the "aside"/features right-panel color affects this.
//const AACompliantBloomBlue = "#177c8a";

// declare module "@mui/styles" {
//   // eslint-disable-next-line @typescript-eslint/no-empty-object-type, @typescript-eslint/no-empty-interface
//   interface DefaultTheme extends Theme {}
// }

// lots of examples: https://github.com/search?q=createMuiTheme&type=Code
export const lightTheme = createTheme({
  //this spacing doesn't seem to do anything. The example at https://material-ui.com/customization/default-theme/
  // would be spacing{unit:23} but that gives an error saying to use a number
  //spacing: 23,
  palette: {
    primary: { main: kPrimary, contrastText: appTheme.colors.textOnAccent },
    secondary: { main: kBloomPurple },
    warning: { main: kBloomGold },
    text: { disabled: kBloomDisabledText },
    action: {
      disabled: kBloomDisabledText,
      disabledOpacity: kBloomDisabledOpacity,
    },
  },
  typography: {
    fontSize: 12,
    fontFamily: kUiFontStack,
    h6: {
      fontSize: "1rem",
    },
  },
  components: {
    MuiLink: {
      variants: [
        {
          props: { variant: "body1" },
          style: {
            variantMapping: {
              h6: "h1",
            },
          },
        },
      ],
      // This makes all MuiLinks (import { Link as MuiLink } from "@mui/material";)
      // default to our blue color. Note that it doesn't apply to plain <a> react
      // components.
      styleOverrides: {
        root: {
          color: kPrimary,
        },
      },
    },

    MuiTooltip: {
      styleOverrides: {
        tooltip: {
          backgroundColor: kPrimaryTextBackground,
          fontSize: "12px",
          fontWeight: "normal",
          padding: "10px",
          a: {
            color: "white",
            textDecorationColor: "white",
          },
        },
        arrow: {
          color: kPrimaryTextBackground,
        },
      },
    },
    MuiCheckbox: {
      styleOverrides: {
        root: {
          // for some reason,  in Material-UI 4.0 without this, we instead get unchecked boxes having the color of secondary text!!!!
          color: kPrimary,
          // In Material-UI 4.0, these just FLAT OUT DON'T WORK, despite the documentation, which I read to say that, if we didn't
          // specify a `color` above, would then let us specify the color you get for primary and secondary. See https://github.com/mui-org/material-ui/issues/13895
          colorPrimary: "green", //kPrimary,
          colorSecondary: "pink", //kBloomPurple
        },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        head: {
          backgroundColor: "#F5F5F5",
          fontWeight: "bold",
        },
      },
    },
  },
});

/**
 * Build the dark MUI theme. Pass a `brand` color to re-skin the app's primary
 * accent (the contained buttons, selected-card rings, etc.) and the brand-tinted
 * text; everything derives from that single color. Omit it for the shipped gold.
 *
 * NOTE: MUI runs color math (decomposeColor/alpha) on palette values, which
 * cannot parse `var(...)`. So palette entries use raw literal colors rather than
 * the live `theme.colors` var references. (styleOverrides below are plain CSS
 * and stay live-tunable.)
 */
export function createDarkTheme(brand?: string | null): Theme {
  const derived = brand ? deriveBrandColors(brand) : null;
  const primaryMain = brand || defaultThemeColors.accent;
  const contrastText = derived?.textOnAccent ?? defaultThemeColors.textOnAccent;
  const accentHover = derived?.accentHover ?? defaultThemeColors.accentHover;

  return createTheme(lightTheme, {
    palette: {
      mode: "dark",
      primary: { main: primaryMain, contrastText },
      secondary: { main: kBloomPurple },
      background: {
        default: defaultThemeColors.appBackground,
        paper: defaultThemeColors.surface,
      },
      text: {
        primary: defaultThemeColors.textPrimary,
        secondary: derived?.textSecondary ?? defaultThemeColors.textSecondary,
        disabled: kGreyOnDarkColor,
      },
      divider: defaultThemeColors.borderMuted,
      // Black in lightTheme. createTheme does not work these out again for the dark mode.
      action: {
        disabled: derived?.textMuted ?? defaultThemeColors.textMuted,
        disabledBackground: "rgba(255, 255, 255, 0.12)",
      },
    },
    shape: {
      borderRadius: 5,
    },
    components: {
      // Override the gold literals baked into lightTheme so links, tooltips and
      // checkboxes follow the brand color too.
      MuiLink: {
        styleOverrides: { root: { color: primaryMain } },
      },
      MuiTooltip: {
        styleOverrides: {
          tooltip: { backgroundColor: accentHover },
          arrow: { color: accentHover },
        },
      },
      MuiCheckbox: {
        styleOverrides: { root: { color: primaryMain } },
      },
      MuiPaper: {
        styleOverrides: {
          root: {
            backgroundImage: "none",
            backgroundColor: appTheme.colors.surface,
            border: `1px solid ${appTheme.colors.borderMuted}`,
            boxShadow: appTheme.colors.panelShadow,
          },
        },
      },
      MuiAlert: {
        // It is a Paper, but lies flat in the text around it.
        styleOverrides: { root: { boxShadow: "none" } },
      },
      MuiButton: {
        styleOverrides: {
          root: {
            borderRadius: 999,
            textTransform: "none",
            fontWeight: 600,
          },
        },
      },
      MuiTextField: {
        defaultProps: {
          variant: "outlined",
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            backgroundColor: appTheme.colors.surfaceAlt,
            borderRadius: 12,
            // Otherwise it gets the color of disabled text, which is brighter than the usual border.
            "&.Mui-disabled .MuiOutlinedInput-notchedOutline": {
              borderColor: appTheme.colors.borderMuted,
            },
          },
          notchedOutline: {
            borderColor: appTheme.colors.border,
          },
        },
      },
      MuiSelect: {
        styleOverrides: {
          icon: {
            color: appTheme.colors.textSecondary,
          },
        },
      },
      MuiCssBaseline: {
        styleOverrides: highContrastScrollbarStyleOverrides,
      },
    },
  });
}

/** The default (Bloom Blue) dark theme. */
export const darkTheme = createDarkTheme();

/**
 * Hook returning the dark theme rebuilt from the current brand override (set via
 * the dev Theme Tuner). Use this instead of importing `darkTheme` directly in any
 * component that wraps its own ThemeProvider, so it re-skins with the brand too.
 */
export function useBrandedDarkTheme(): Theme {
  const brand = useBrand();
  return useMemo(() => createDarkTheme(brand), [brand]);
}

const toolboxTextColor = "#d2d2d2";
const kToolboxDisabledOpacity = 0.5;
const kToolboxFontSize = 11; // in px

export const toolboxTheme = createTheme({
  palette: {
    primary: { main: kPrimary },
    secondary: { main: kBloomPurple },
    warning: { main: kBloomGold },
    text: { primary: toolboxTextColor, disabled: kBloomDisabledText },
    action: {
      //disabled: kBloomDisabledText,
      //disabledOpacity: kToolboxDisabledOpacity
    },
  },
  typography: {
    fontSize: kToolboxFontSize, // text is smaller in the toolbox
    fontFamily: kUiFontStack,
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: highContrastScrollbarStyleOverrides,
    },
    MuiLink: {
      variants: [
        {
          props: { variant: "body1" },
          style: {
            variantMapping: {
              h6: "h1",
            },
          },
        },
      ],
    },

    MuiTooltip: {
      styleOverrides: {
        tooltip: {
          placement: "bottom",
          backgroundColor: kPrimaryTextBackground,
          fontSize: "12px",
          fontWeight: "normal",

          // This forces all tooltips to be this width, even short ones like "Delete".
          // I tried changing it to maxWidth, which improves the size of short ones,
          // but then the arrows come out in the wrong place and/or the tooltips extend
          // outside the toolbox and cause it to scroll horizontally. It's less bad to leave
          // it like this.  I have no idea why the placement of the tooltip itself and
          // its arrow is so much worse when the width is not fixed.
          width: "165px", // width of the toolbox (which is 185px) minus a bit of padding
          a: {
            color: "white",
            textDecorationColor: "white",
          },
        },
        popper: {
          zIndex: 200000,
        },
        arrow: {
          color: kPrimaryTextBackground,
        },
      },
    },

    MuiFormGroup: {
      styleOverrides: {
        root: {
          // getting the spacing I want from radio groups
          "&[role=radiogroup]": { gap: "5px" },
        },
      },
    },

    MuiFormControlLabel: {
      styleOverrides: {
        label: {
          fontSize: "10px",
          "&.Mui-disabled": {
            opacity: kToolboxDisabledOpacity,
            color: kBloomToolboxWhite,
          },
          ".impairmentVisualizerBody &, .musicBody &, .ui-motionBody &": {
            // I'm not sure why we have the 10px above, but
            // I don't want to risk breaking other layouts when I'm
            // just trying to get these tools
            // to have consistent font sizes...
            fontSize: `${kToolboxFontSize}px`,
            // This is a hack to fix the label alignment of radio buttons
            // in toolbox. I spent too much time trying to fix these and
            // the checkbox labels in a more principled way before giving up.
            paddingTop: "1px",
          },
        },
        root: {
          alignItems: "flex-start",
          ".bloom-checkbox-label": {
            // This is a hack to fix the label alignment of checkboxes
            // in toolbox. I spent too much time trying to fix these and
            // the radio labels in a more principled way (and without breaking
            // other usages) before giving up.
            paddingTop: "2px",
          },
        },
      },
    },

    MuiRadio: {
      styleOverrides: {
        root: {
          // make radio buttons closer together
          paddingBottom: "0px",
          paddingTop: "0px",
          color: kBloomToolboxWhite,
          "&.Mui-disabled": {
            borderColor: kBloomToolboxWhite,
            color: kBloomToolboxWhite,
            opacity: kToolboxDisabledOpacity,
          },
        },
      },
    },

    MuiCheckbox: {
      styleOverrides: {
        root: {
          color: kBloomToolboxWhite,
        },
      },
    },

    MuiTypography: {
      styleOverrides: {
        h2: {
          fontSize: `${kToolboxFontSize}px`,

          marginBottom: "5px",
        },
      },
    },

    MuiSwitch: {
      styleOverrides: {
        root: {
          // for some reason, without this tweak,
          // the switch sticks out to the left over the left of its container
          marginLeft: "6px",
        },
        track: {
          backgroundColor: kPrimary,
        },
        thumb: {
          backgroundColor: kBloomToolboxWhite,
        },
      },
    },

    MuiButton: {
      styleOverrides: {
        root: {
          // fill the width of the slim toolbox, this makes multiple
          // buttons in the Talking book tool "Advanced" section look good next to each other
          width: "100%",
          textTransform: "none", // Material buttons are all caps by default
          color: toolboxTextColor,
          "&, &:hover": {
            borderWidth: "2px",
          },
          // set the color of the icon in the button to red
          "& .MuiButton-startIcon": {
            color: kPrimary,
          },
        },
        outlined: {
          justifyContent: "flex-start",
          "&.Mui-disabled": {
            borderColor: kBloomToolboxWhite,
            color: kBloomToolboxWhite,
            opacity: kToolboxDisabledOpacity,

            ".MuiButton-startIcon": {
              color: kBloomToolboxWhite,
            },
          },
        },
      },
    },
    // Because of our dark background in the toolbox, disabled items need to be lighter
    MuiDivider: {
      styleOverrides: {
        root: {
          backgroundColor: "#d4d4d480",
          marginTop: "5px",
          marginBottom: "5px",
        },
      },
    },
  },
});

// Just over help bubbles, but under topic dialog
const toolboxZIndex = 18000; // cf @toolboxZIndex in bloomUI.less
const toolboxPopupZIndex = toolboxZIndex + 1; // cf @toolboxPopupZIndex in bloomUI.less

export const kToolboxContentPadding = "15px"; // cf @toolboxContentPadding in bloomUI.less

// This theme is primarily designed to wrap around a Select in the toolbox.
// Since the popup background is white, we need to make the text darker.
// The chosen color is one Mui uses a lot, and we've already copied it in a few places.
// We also mess with a few other things to make the input component look better
// (including reverting the text color). That part could be done with Emotion, but
// it's cleaner to do all the styling for Select here, and we can't change the popup
// properties like that because it's not a child of the main component that the Select
// generates.
// I've given it a more general name since it might be useful for other things that
// create popups in the toolbox.
export const toolboxMenuPopupTheme = createTheme(toolboxTheme, {
  palette: {
    text: { primary: "rgb(0.0.0.87)" },
  },
  components: {
    MuiInput: {
      styleOverrides: {
        root: {
          color: toolboxTextColor,
          border: `2px solid ${toolboxTextColor}`,
          borderRadius: "7px",
          paddingLeft: "10px",
          paddingTop: "3px",
          width: "95%",
          "&::after": {
            // Normally there is a 2px border when the dropdown menu is open. I like it better without it, because
            // the removal of the effect seems a little off because the border persists until after you select AND THEN after you click somewhere else.
            borderBottomWidth: "0px",
          },
        },
      },
    },
    // If we don't mess with popover zIndex (which currently defaults to 1300), it will be
    // behind the toolbox, and since it is absolutely positioned in the expectation that it
    // will be above it, it wont' be visible at all.
    // I don't know why we need both of these (Copilot suggested a much larger set),
    // but experimentally this works and removing either of them does not.
    MuiPopover: {
      styleOverrides: {
        // This targets the root of the popover
        root: {
          zIndex: toolboxPopupZIndex,
        },
      },
    },
    MuiMenu: {
      styleOverrides: {
        // The Menu's paper element
        paper: {
          zIndex: toolboxPopupZIndex,
        },
      },
    },
  },
});
