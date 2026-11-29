pub mod trait_speed_preview;
pub mod trait_power_query;
pub mod trait_incoming_query;
pub mod ability_hooks;
pub mod composite_trait;
pub mod dynamic_trait_registry;
pub mod scripted_trait;
pub mod skill_effect;
pub mod skill_effect_helpers;
pub mod skill_effect_registry;
pub mod skill_effects;
pub mod r#trait;
pub mod rule_capability;
pub mod trait_aware_hooks;
pub mod trait_plugin;
pub mod trait_registry;
pub mod traits;

pub use ability_hooks::{AbilityHooks, EmptyAbilityHooks};
pub use dynamic_trait_registry::DynamicTraitRegistry;

/// 全局默认特性注册表单例（进程级 OnceLock）。
///
/// 供**无 hooks 字段**的上下文（如 `EngineContext` 效果实现内）按特性名解析特性，
/// 避免逐调用重建注册表（L1-015）。与 `TraitRegistry::default_registry()` 内容一致：
/// 两者都是只读静态注册，运行期不变。
pub fn trait_registry_singleton() -> &'static TraitRegistry {
    static REGISTRY: std::sync::OnceLock<TraitRegistry> = std::sync::OnceLock::new();
    REGISTRY.get_or_init(TraitRegistry::default_registry)
}

/// 全局默认技能效果注册表单例（进程级 OnceLock，CORR-BATTLE-012 批E-③ 新增）。
///
/// 供**无 registry 字段**的上下文（如 LegalActionGenerator 的选择技能变体展开）
/// 按技能名解析效果。与引擎持有的 `SkillEffectRegistry::default_registry()`
/// 内容一致：只读静态注册，运行期不变。
pub fn skill_effect_registry_singleton() -> &'static SkillEffectRegistry {
    static REGISTRY: std::sync::OnceLock<SkillEffectRegistry> = std::sync::OnceLock::new();
    REGISTRY.get_or_init(SkillEffectRegistry::default_registry)
}
pub use r#trait::{EntryType, Trait};
pub use rule_capability::RuleCapability;
pub use skill_effect::SkillEffect;
pub use skill_effect_helpers::SkillEffectHelpers;
pub use skill_effect_registry::SkillEffectRegistry;
pub use trait_aware_hooks::TraitAwareHooks;
pub use trait_plugin::TraitPlugin;
pub use trait_registry::TraitRegistry;
pub use traits::{
    AbsoluteOrderTrait, AnKeTrait, AnMianTrait, BaoJianWangPaiTrait, BaoLieYuMiTrait,
    BaoRanTrait, BaoShiTrait, BaoShouPaiTrait, BaoWeiTrait, BeiMinTrait, BenPoMingTrait,
    BianXingHuoHuaTrait, BingFengTrait, BingZuanTrait, BingXueHunPoTrait, BoLangGuTrait,
    BoWuTrait, BuSiNiaoTrait, BuXiuTrait, BuYiTrait, CaiJueTrait, CaoMuSuXingShiTrait,
    ChaDuoFenTrait, ChangJiuBaoCunZhiFaTrait, ChaoFuTrait, ChaoJiDianChiTrait,
    ChengFengLianJiTrait, ChongQunGuWuTrait, ChongQunTuXiTrait, CiFuTrait, CuiLianHuoTrait,
    DaHuoQiuTrait, DaLaoYiBiTrait, DaXueQiuTrait, DaoHunLingTrait,  DaoWangTrait,
    DeCunJinChiTrait, DeepOxygenCycleTrait, DiMaiKuiZengTrait, DiMaiTrait, DiYanYeTrait,
    DianLiuCiJiTrait, DianRanTrait, DianZiYinYueTrait, DingXiangJingLianTrait, DongTuTrait,
    DouJiTrait, DuMoGuTrait, DuXianTrait, DuYaTrait, DuiLiuTrait, DuoMuTrait,
    DuoRenSuSheTrait, EMoDeWanYanTrait, FanLaJiTongTrait, FanYinLieTrait, FangGuoZaiBaoHuTrait,
    FengSuYiTrait,
    FuFangTangJiTrait, FuGeiEMoDeShuJiaTrait, FuZhiXunHuanTrait, GaoNongShengWuJianTrait,
    GongMingTrait, GouZhuangQiYueZheTrait, GuAoTrait, GuQiTrait, GuangDuHuanSuanTrait,
    GuanXingTrait, GuoWangDeWeiYanTrait, HaoXiangHuaiXiangTrait, HePaiTrait,
    HeXianGongZhenTrait, HengLiangTrait, HuaJianTrait, HuaJingLingTrait, HuanDieTrait,
    HuiSeXiaoXiangTrait, HuiYouTrait, JiDuTrait, JiLiDingPianTrait, JiXieBianShiTrait,
    JiaGeXueQiuTrait, JiaHuoTrait, JianRenKaiJiaTrait, JieJingShuiTrait, JiePiTrait,
    JiYinBianJiTrait, JinRunTrait,
    JingHuaTrait, JingXiaTrait, JingTiTrait, JiuWanJuTrait, JuFengTrait, KaKaChongCiTrait, KeQiuTrait,
    KuaiChongTrait, KuaiChuiTrait, KuangHuanKaiShiTrait, KuoSanQinShiTrait,
    LaLaDuiZhangTrait, LangChaoTrait, LengGuangYuanTrait, LianXuFuHeTrait, LingHunZhuoShangTrait,
    LingLanWanZhongTrait, LiuShaTongZhiZheTrait, LiuXueShengTrait, MangCongTrait,
    MangNingTrait, ManReXingTrait, MaoJingLingDeLiWuTrait, MeiLaDeFanYingTrait,
    MeiZhaCaoTrait, MingJiYuYueLiangTrait, MoBiWuSiTrait, MoShuMaoTrait, MuKongTrait, MuTongXiFaTrait,
    NaiHuoWangTrait, NoTrait, OxygenCycleTrait, PanGenMuTrait, PengCiTrait, PiPaTrait,
    PoKongTrait, PolarizationTrait, QiFeiJiaSuTrait, QiMingTrait, QiYueDeXingZhuangTrait,
    QiangZhiGuoLvTrait, QinShiTrait, QingYaTrait, QiongDingZhiXiaTrait,
    QuanBianZhenTrait, QuanShenGuanZhuTrait, ReChengXiangTrait, RenXinTrait, RongFenXingGuangTrait,
    RongJieFuShiTrait, RongJieKuoSanTrait, SaTuoYiTiTrait, SanGuZuoQiTrait, SanReTrait,
    SaoDangTrait, ShanHuGuTrait, ShangSuoTrait, ShaoBingTrait, ShellTuckTrait,
    ShenJingBaiLianTrait, ShenTouTrait, ShengHuoQiShiTrait, ShengWuDianTrait,
    ShengWuJianTrait, ShengYanTrait, ShengZhangTrait, ShiKeTrait, ShiTianPingTrait,
    ShiTouDaCanTrait, ShouHuZheTrait, ShouHuZhiXinTrait, ShouWangXingTrait,
    ShouWangZheTrait, ShuangXiangGuangSuTrait, ShuiYiFeiShengTrait, ShuiYiTuiJinTrait,
    ShunFengTrait, SiWeiZhiDunTrait, SouGuaTrait, TanDeWuYanTrait, TanXinSuanFaTrait,
    TeShuQingJieChangJingTrait, TengNuoTrait, TianTongDiMingTrait, TingQiXiongPuTrait,
    TongZhongDaoYingTrait, TuShuShouWeiZheTrait, TuYaTrait, TunJiTrait,
    WangZiDeNuoYanTrait, WeiSheTrait, WuChaBieGuoLvTrait, WuGuiTaLiLunTrait, WuYouWuLvTrait,
    XiaHeiShouTrait, XianZhiTrait, XiangXinLiTrait, XiangZhengTrait, XiaoBoKuaiTrait,
    XiaoTouXiaoMoTrait, XiJiPanTrait, XiShouHuaBaoTrait, XiShuaTrait, XiTongFaYuTrait,
    XingDiShanLiangTrait, XuDianChiTrait, XuJiaBaoXiangTrait, XueXingXiYinTrait,
    YanSeFanYingTrait, YangFenNeiXunHuanTrait, YangFenZhongXiShouTrait,
    YeXingGanGuanTrait, YiLeiTrait, YiYiGuXingTrait, YiZhouTrait, YinYouZhiXianTrait,
    YingBinTrait, YingYangYePaoTrait, YongGanTrait, YouQiuBiYingTrait, YouYiTrait,
    YouYiZhiGuoTrait, YuJiaQinZhengTrait, YuJingTrait, YuXingXingTongXingTrait,
    YuZhouZhiYanTrait, YueGuangShenPanTrait, YueXiangTrait, YueYaXueGaoTrait,
    YunLuoTrait, ZhengQiGeMingTrait, ZhaShouTrait, ZhaSiTrait, ZhanChiTrait,
    ZhangChiYouDuTrait, ZhenFenChongXinTrait, ZhengDianBaoShiTrait,
    ZhengQiPengZhangTrait, ZhengWeiBaoJianTrait, ZhiHuiJiaTrait, ZhuHunNiaoTrait,
    ZhuRanTrait, ZhuangDanTrait, ZhuaDaoNiLeTrait, ZhuiXingTrait, ZhuoMiCangTrait,
    ZhuanZhuLiTrait, ZuiHaoDeHuoBanTrait, ZiYangTrait, ZiYouPiaoTrait, ZuoEMengTrait,
    ZuZhouTrait,
};

// ── S5 爆料批（ADR-202 B1 · 2026-10-27）──
pub use traits::{
    ChuBeiJinTrait, ChongCaoDuoTangTrait, ELongDeSheWangTrait, GaoChuiXueTrait,
    HuanTianDingGuTrait, HuanYaTrait, HuDuTrait, JianYingTrait, ShaTanJiePaiTrait,
    YinTouCunTrait, YouXiDeBenZhiTrait,
};
// ── S5 未注册特性补实（ADR-304）──
pub use traits::{
    LieBingZuanTrait, ShenCengQinShiTrait, ShengLongDeShouHuTrait, ShengLongDeXinYuanTrait,
    TuShuiTrait,
};