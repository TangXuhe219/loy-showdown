pub mod phash_matcher;
pub mod scene_detector;
pub mod color_fingerprint;
pub mod avatar_hybrid_matcher;
pub mod recognition_pipeline;
pub mod flag_color;
pub mod digit_matcher;
pub mod ocr_roi;
pub mod lineup_recognizer;
pub mod card_scan_template;
pub mod sprite_normalize;

pub use card_scan_template::{game_card_layout_regions, ScanRegion};
pub use phash_matcher::{PhashMatcher, PhashMatch, compute_phash_from_rgba, compute_phash_from_gray, hamming_distance};
pub use scene_detector::{SceneDetector, SceneType};
pub use color_fingerprint::{ColorFingerprint, FrameColorMask, HueHistogramConfig, compute_hue_histogram, compute_color_fingerprint, compute_color_content_ratio, cosine_similarity, default_frame_masks};
pub use avatar_hybrid_matcher::{AvatarTemplate, AvatarMatchResult, AvatarCandidate, MaskedAvatarTemplate, MaskedSceneParams, match_avatar, match_avatar_masked, crop_avatar_to_gray_48};
pub use recognition_pipeline::{RecognitionPipeline, LineupResult, RecognizedPet, Tier};
pub use flag_color::{detect_flag_color, FlagColor, FlagColorResult};
pub use digit_matcher::{DigitTemplate, DigitMatcher, match_digit_line, ncc_gray, resize_bilinear};
pub use ocr_roi::{RoiImage, PreprocessProfile, crop_roi, preprocess_roi};
pub use lineup_recognizer::{
    LineupRecognizer, LineupScanInput, OcrTextBox, LineupScanResult, RecognizedPetSlot,
    RecognizedForm, RecognizedNature, RecognizedIvs, RecognizedBloodline, RecognizedSkill,
    RecognizedResonanceMagic,
};