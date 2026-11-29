"""分析 Bwiki 技能页面 HTML 结构，定位技能图标 URL。

抓取单个技能页面（如防反），分析其中所有 patchwiki.biligame.com 图片 URL，
找出技能图标的位置和命名规律。

目标：确定单独技能页面中技能图标 URL 的提取方式，
用于编写 28 个问题技能的图标抓取脚本。
"""
import re
import sys
from pathlib import Path
from urllib.parse import quote

# 添加 tools 目录到 path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from bwiki_common import create_session, fetch_page, setup_logging

logger = setup_logging(verbose=True)

# 用户提供的防反页面 URL
SKILL_NAMES = ['防反', '借用', '偷袭']  # 测试多个技能页面

session = create_session()

for skill_name in SKILL_NAMES:
    url = f'https://wiki.biligame.com/rocom/{quote(skill_name)}'
    print(f'\n{"=" * 80}')
    print(f'分析技能: {skill_name}')
    print(f'URL: {url}')
    print(f'{"=" * 80}')

    html = fetch_page(session, url, logger)
    if not html:
        print(f'  抓取失败')
        continue

    print(f'HTML 长度: {len(html)} 字符')

    # 1. 查找所有 Skill_ 数字.png 的 URL
    skill_urls = re.findall(
        r'(https://patchwiki\.biligame\.com/images/rocom/[^"\s]+Skill_\d+\.png[^"\s]*)',
        html
    )
    print(f'\n--- Skill_*.png URL（{len(skill_urls)} 个） ---')
    for u in skill_urls[:10]:
        print(f'  {u}')

    # 2. 查找所有 patchwiki.biligame.com 图片 URL
    all_img_urls = re.findall(
        r'(https://patchwiki\.biligame\.com/images/rocom/[^"\s]+\.png[^"\s]*)',
        html
    )
    print(f'\n--- 所有 patchwiki 图片 URL（{len(all_img_urls)} 个，前 20 个） ---')
    for u in all_img_urls[:20]:
        print(f'  {u}')

    # 3. 查找 <img> 标签中的 alt 和 src
    img_pattern = re.compile(
        r'<img[^>]*\salt="([^"]*)"[^>]*\ssrc="([^"]*)"',
        re.IGNORECASE
    )
    img_alt_src = img_pattern.findall(html)
    print(f'\n--- <img alt=... src=...> 对（{len(img_alt_src)} 个，前 20 个） ---')
    for alt, src in img_alt_src[:20]:
        print(f'  alt={alt!r:60s} src={src}')

    # 4. 查找标题附近的图标（页面顶部技能图标）
    # Bwiki 技能页面通常在顶部有技能图标
    title_pos = html.find('<h1')
    if title_pos > 0:
        # 取标题前后 2000 字符分析
        context = html[max(0, title_pos - 1000):title_pos + 3000]
        title_imgs = re.findall(
            r'(https://patchwiki\.biligame\.com/images/rocom/[^"\s]+\.png[^"\s]*)',
            context
        )
        print(f'\n--- h1 标题附近图片 URL（{len(title_imgs)} 个） ---')
        for u in title_imgs[:10]:
            print(f'  {u}')

    # 5. 查找 skill-icon / skill-head 等可能的 CSS 类
    skill_class_pattern = re.compile(
        r'class="[^"]*skill[^"]*"[^>]*>([^<]{0,200})',
        re.IGNORECASE
    )
    skill_classes = skill_class_pattern.findall(html)
    print(f'\n--- 含 "skill" 的 CSS 类片段（{len(skill_classes)} 个，前 10 个） ---')
    for s in skill_classes[:10]:
        print(f'  {s!r}')

    # 反爬延迟
    import time
    import random
    delay = random.uniform(2, 4)
    print(f'\n等待 {delay:.1f}s (反爬)...')
    time.sleep(delay)
