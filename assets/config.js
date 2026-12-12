/* 高一二班热搜榜 · 全校版部署配置（公开信息，不含任何密钥）
   换仓库名 / 用户名 / 分支时，只改这一个文件。
   - repo：网站本体（公开仓库），GitHub Pages 从这里发布
   - classes：1~25 班，每班一个【独立的私有仓库】data1 ~ data25
     仓库里放 hotlist.json（榜单数据 + 历史）和 uploads/（图片）
     只有拿到对应班令牌的人才能读写，真正权限隔离
   注意：令牌绝不写进这个文件，只保存在每台设备的浏览器里。 */
window.GY2_CONFIG = {
  owner: "tim261004",            // GitHub 用户名
  repo: "hot",                   // 网站仓库（公开，GitHub Pages 部署）
  dataBranch: "main",            // 各班数据仓库的分支
  classes: {
    count: 25,                   // 班级数量
    defaultClass: 2,             // 默认显示的班级（高一2班）
    repoPrefix: "data",          // 每班仓库名：data + 班级号 → data1 ~ data25
    dataPath: "hotlist.json"     // 每个班仓库里存放榜单的文件
  },
  uploadDir: "uploads",          // 详情页图片存放在各班仓库的 uploads/ 目录
  pollInterval: 60000            // 多端同步轮询间隔（毫秒）
};
