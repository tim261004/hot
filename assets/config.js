/* 高一二班热搜榜 · 全校版部署配置（公开信息，不含任何密钥）
   换仓库名 / 用户名 / 分支时，只改这一个文件。
   - repo：网站本体（公开仓库），GitHub Pages 从这里发布
   - dataRepo：全校数据（私有仓库），只有拿着令牌的人才能读写
   - classes：1~25 班，每个班的数据放在 data/classes/01.json ... 25.json
   注意：令牌绝不写进这个文件，只保存在每台设备的浏览器里。 */
window.GY2_CONFIG = {
  owner: "tim261004",            // GitHub 用户名
  repo: "hot",                   // 网站仓库（公开，GitHub Pages 部署）
  dataRepo: "hot-data",          // 数据仓库（私有，全校 25 个班的榜单都放这里）
  dataBranch: "main",            // 数据仓库的分支
  classes: {
    count: 25,                   // 班级数量
    defaultClass: 2,             // 默认显示的班级（高一2班）
    dataDir: "data/classes"      // 每个班的数据目录，文件名 01.json ~ 25.json
  },
  uploadDir: "data/uploads",     // 详情页图片存放目录
  pollInterval: 60000            // 多端同步轮询间隔（毫秒）
};
