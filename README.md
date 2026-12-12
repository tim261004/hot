# 热搜榜

一个班级热搜网页：榜单可以编辑、每条热搜都有独立详情页，详情页支持添加文字、图片和视频；带「热搜历史」，按日期 / 小时 / 分钟归档每一次榜单变化。

**已支持多端同步**：榜单数据和图片保存在 GitHub 仓库里，手机、平板、电脑打开同一个网址看到的是同一份榜单，任何一台设备改动后，其他设备会自动刷新。


## 访问地址

```
https://tim261004.github.io/hot/
```





双击 `index.html` 即可使用（推荐 Chrome / Edge）。此时是纯本机模式，改动不会同步到云端。


## 文件结构

```
index.html            页面结构
assets/config.js      部署配置（仓库名、分支、轮询间隔）
assets/cloud.js       云端同步层（GitHub 读写、令牌管理）
assets/app.js         页面逻辑（榜单、编辑、详情、富内容、历史、同步）
assets/seed.js        初始热搜内容
assets/styles.css     样式
assets/img/*.svg      详情页插图
```


