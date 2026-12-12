/* 高一二班热搜榜 · 部署配置（公开信息，不含任何密钥）
   换仓库名 / 用户名 / 分支时，只改这一个文件。
   - main 分支：网站本体，GitHub Pages 从这里发布
   - data 分支：榜单数据和图片，改热搜不会触发网站重建 */
window.GY2_CONFIG = {
  owner: "tim261004",            // GitHub 用户名
  repo: "hot",           // 仓库名
  dataBranch: "data",            // 数据所在分支
  dataPath: "data/hotlist.json", // 榜单数据文件
  uploadDir: "data/uploads",     // 详情页图片存放目录
  pollInterval: 20000            // 多端同步轮询间隔（毫秒）
};
