/* =========================================================================
   网站内容配置 · Site content config
   这是你最需要编辑的文件：站点名称、个人信息、社交链接、引语、书签、Dock 应用都在这里。
   This is the main file to edit: site name, profile, socials, quotes, bookmarks and Dock apps.
   改完后重新执行 `npm run build` 并部署即可。 Rebuild & redeploy after editing.
   ========================================================================= */

export const site = {
  /** 浏览器标题与导航栏左上角显示的名称 */
  name: 'My Photo Journal',
  /** 页脚与分享卡片上的副标题 */
  nameZh: '你的名字 · Your Name',
  /** 正式域名（用于 SEO、分享卡片与 sitemap），部署后改成你自己的 */
  url: 'https://example.com',
  /** Glance 资讯台挂载路径（与 Caddyfile 保持一致） */
  glancePath: '/glance/',
  description: '个人摄影与旅行主页：摄影作品与足迹地图、数字图书馆和资讯台。',
};

export const profile = {
  name: '你的名字',
  englishName: 'Your Name',
  /** 默认头像；登录站长后也可以在首页名片上直接上传替换 */
  avatar: '/assets/avatar-placeholder.svg',
  role: '摄影爱好者 · 旅行者',
  cities: '常住城市 · 家乡',
  status: '正在路上',
  bio: '在这里写一段自我介绍：喜欢拍什么、去过哪里、正在做什么。登录站长后可以在首页名片上直接修改这些文字。',
  location: '常住城市',
};

/** 关于页的社交账号卡片，不需要的删掉即可 */
export const authorSocials = [
  { id: 'github', name: 'GitHub', handle: '@your-name', desc: '代码与开源项目', url: 'https://github.com/' },
  { id: 'instagram', name: 'Instagram', handle: '@your-name', desc: '日常随拍', url: 'https://www.instagram.com/' },
  { id: 'xiaohongshu', name: '小红书', handle: '你的小红书号', desc: '旅行攻略与照片', url: 'https://www.xiaohongshu.com/' },
] as const;

/** 关于页显示的联系邮箱，不想公开就留空数组 [] */
export const authorEmails = [
  { address: 'you@example.com', label: '联系邮箱' },
] as const;

/** 关于页「关注方向」标签 */
export const authorFocus = [
  '风光摄影',
  '城市漫步',
  '旅行记录',
  '阅读',
] as const;

/** 关于页「摄影器材」，不需要就留空数组 [] */
export const authorGear = [
  { label: '机身', value: '你的相机型号' },
  { label: '镜头', value: '你的常用镜头' },
] as const;

/** 关于页「本站历程」时间线 */
export const siteMilestones = [
  { ver: 'V1', title: '网站上线', desc: '摄影馆、足迹地图、数字图书馆与资讯台。' },
] as const;

/** 各页面顶部的一句引语（均为公有领域作品，可随意替换） */
export const quotes = {
  home: { text: '行到水穷处，坐看云起时。', credit: '王维《终南别业》', source: 'https://zh.wikisource.org/wiki/%E7%B5%82%E5%8D%97%E5%88%A5%E6%A5%AD' },
  gallery: { text: '相看两不厌，只有敬亭山。', credit: '李白《独坐敬亭山》', source: 'https://zh.wikisource.org/wiki/%E7%8D%A8%E5%9D%90%E6%95%AC%E4%BA%AD%E5%B1%B1' },
  library: { text: '有些书可浅尝，有些可一口吞下，少数须细嚼慢咽。', credit: '弗朗西斯·培根《论读书》', source: 'https://www.gutenberg.org/files/575/575-h/575-h.htm' },
  about: { text: '我所遇见的一切，都成了我的一部分。', credit: '丁尼生《尤利西斯》', source: 'https://www.gutenberg.org/ebooks/8601' },
};

/** 首页「世界时钟」组件显示的城市（tz 为 IANA 时区名） */
export const worldClocks = [
  { tz: 'Asia/Shanghai', label: '北京' },
  { tz: 'Asia/Tokyo', label: '东京' },
  { tz: 'Europe/London', label: '伦敦' },
  { tz: 'America/New_York', label: '纽约' },
  { tz: 'America/Los_Angeles', label: '洛杉矶' },
] as const;

/** 摄影馆编辑照片时「常用城市坐标速填」下拉框，按需增删（照片带 GPS 时会自动读取，无需手填） */
export const cityPresets = [
  { name: '北京', lat: 39.9042, lng: 116.4074 },
  { name: '上海', lat: 31.2304, lng: 121.4737 },
  { name: '广州', lat: 23.1291, lng: 113.2644 },
  { name: '成都', lat: 30.5728, lng: 104.0668 },
  { name: '杭州', lat: 30.2741, lng: 120.1551 },
  { name: '香港', lat: 22.3193, lng: 114.1694 },
  { name: '东京', lat: 35.6762, lng: 139.6503 },
  { name: '伦敦', lat: 51.5072, lng: -0.1276 },
  { name: '巴黎', lat: 48.8566, lng: 2.3522 },
  { name: '纽约', lat: 40.7128, lng: -74.006 },
] as const;

/** 顶部导航 */
export const nav = [
  { href: '/', label: '首页' },
  { href: '/gallery/', label: '摄影馆' },
  { href: '/library/', label: '图书馆' },
  { href: '/news/', label: '资讯' },
  { href: '/about/', label: '关于' },
] as const;

export const services = [
  {
    id: 'gallery',
    title: '摄影作品馆',
    kicker: 'PHOTOGRAPHY',
    description: '瀑布流相册、全屏灯箱、EXIF 拍摄参数、原图下载与足迹地图。',
    href: '/gallery/',
    page: '/gallery/',
    health: '/api/health/hub-api',
    icon: 'camera',
    objectImg: '/assets/objects/obj-gallery-camera.webp',
  },
  {
    id: 'glance',
    title: '资讯台',
    kicker: 'DAILY NEWS',
    description: '基于 Glance 的 RSS / Hacker News / GitHub 趋势聚合。',
    href: '/news/',
    page: '/news/',
    health: '/api/health/glance',
    icon: 'news',
    objectImg: '/assets/objects/obj-news.webp',
  },
] as const;

/** 首页「书签」窗口里的常用网站 */
export const bookmarks = [
  {
    category: '摄影与旅行',
    items: [
      { name: 'Unsplash', desc: '免费可商用的摄影作品', url: 'https://unsplash.com' },
      { name: 'Windy', desc: '天气、云图与日出日落预测', url: 'https://www.windy.com' },
      { name: 'Light Pollution Map', desc: '星空观测与光污染地图', url: 'https://www.lightpollutionmap.info' },
    ],
  },
  {
    category: '常用',
    items: [
      { name: 'Wikipedia', desc: '自由的百科全书', url: 'https://www.wikipedia.org' },
      { name: 'Project Gutenberg', desc: '公版电子书', url: 'https://www.gutenberg.org' },
    ],
  },
] as const;

/** 首页桌面 Dock 中的应用（顺序即 Dock 顺序；href 为空表示只弹窗不跳转） */
export const desktopApps = [
  { id: 'gallery', label: '摄影馆', href: '/gallery/', icon: 'camera', tint: '#3b2e19', desc: '摄影作品与足迹地图。' },
  { id: 'library', label: '图书馆', href: '/library/', icon: 'book', tint: '#3f2918', desc: '书籍与读书笔记。' },
  { id: 'news', label: '资讯', href: '/news/', icon: 'news', tint: '#3a221d', desc: '每日资讯与开源动态。' },
  { id: 'bookmarks', label: '书签', href: '', icon: 'bookmark', tint: '#312b1b', desc: '常用网站。' },
  { id: 'about', label: '关于', href: '/about/', icon: 'info', tint: '#2b241d', desc: '关于我与本站。' },
] as const;
