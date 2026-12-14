const obj=(id,kind,name,extra={})=>({id,kind,name,school_id:'school',credits:null,aliases:[],revision:1,updated_at:'2026-10-27T00:00:00Z',...extra});
const school=obj('school','school','Test University');
const course=obj('course','course','Test Course',{department_id:'dept',address_id:'course'});
const teacher=obj('teacher-a','teacher','Teacher A',{address_id:'teacher-a'});
const otherTeacher=obj('teacher-b','teacher','Teacher B',{address_id:'teacher-b'});
const terms=[obj('fall','term','Fall semester'),obj('spring','term','Spring semester')];
const offerings=[obj('offering-fall','term_course','Fall offering',{course_id:'course',term_id:'fall'}),obj('offering-spring','term_course','Spring offering',{course_id:'course',term_id:'spring'})];
const classes=[obj('class-one','class','Class One',{term_course_id:'offering-fall',category_id:'seminar',nature_id:'optional'})];
const schedules=[obj('schedule','schedule','Teaching time',{class_id:'class-one',time_text:'Monday 09:00',location:'Room A'})];
const directory={term_course:offerings,class:classes,schedule:schedules,school:[school],department:[obj('dept','department','Test College')],category:[obj('seminar','category','Test Seminar')],nature:[obj('optional','nature','Optional')],term:terms,course:[course],teacher:[teacher,otherTeacher]};
const dimensions=Array.from({length:5},()=>({level:3,samples:2,courses:1}));
// Reviews and replies carry 12-character case-sensitive Base62 public IDs.
export const reviewId='Rv7k2Q9mXa3B';
const review={id:reviewId,root_id:reviewId,kind:'course',school_id:'school',target_id:'course',term_id:'fall',title:'A student review',body:'Useful course content.',ratings:[3,3,3,3,3],author:{anonymous:true,handle:'anonymous'},revision:1,published_at:'2026-10-27T00:00:00Z',upvotes:0,downvotes:0,my_vote:0,mine:false,state:'published',can_edit:false};
const enrollments=terms.map((term,i)=>({id:`enrollment-${i}`,subject:'synthetic',school_id:'school',course_id:'course',term_id:term.id,teacher_ids:[i===0?'teacher-a':'teacher-b'],active:true}));
const fulfill=(route,value,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
export async function fixture(page, { courseMissing = false, categoryGroup, course: courseExtra = {}, additionalCourses = [], teacher: teacherExtra = {}, avatars = {}, teacherIds, assessmentMethods = [] } = {}){
  const objects = structuredClone(directory);
  const categoryFilters = () => categoryGroup ? [categoryGroup] : objects.category;
  if (categoryGroup) objects.category[0].canonical_id = categoryGroup.id;
  if (teacherIds) objects.teacher = teacherIds.map(id => obj(id,'teacher',id));
  objects.course[0] = { ...objects.course[0], ...courseExtra };
  objects.course.push(...additionalCourses);
  if (objects.teacher.length) objects.teacher[0] = { ...objects.teacher[0], ...teacherExtra };
  if (courseMissing) for (const kind of ['course', 'term_course', 'class', 'schedule', 'term', 'category', 'nature']) objects[kind] = [];
  await page.route('**/api/v1/**',async route=>{
    if (route.request().method() !== 'GET') return route.fallback();
    const u=new URL(route.request().url()),p=u.pathname;
    if (p === '/api/v1/resources/categories') return fulfill(route, { items: [], next_cursor: '' });
    if (p === '/api/v1/reviews/me/drafts') return fulfill(route, []);
    if (p === '/api/v1/resources') return fulfill(route, { items: [], next_cursor: '' });
    if (p === '/api/v1/legal/documents/review-faq/reading-confirmation') return fulfill(route, { required: false });
    if (p === '/api/v1/verification/me/school-data') return fulfill(route, { state: 'inactive' });
    if (p === '/api/v1/verification/teacher-credentials') return fulfill(route, []);
    const homepage = /^\/api\/v1\/catalog\/objects\/([^/]+)\/teacher-homepage(\/media)?$/.exec(p);
    if (homepage) {
      if (!objects.teacher.some(item => item.id === homepage[1])) return fulfill(route, { code: 'not_found' }, 404);
      return fulfill(route, homepage[2] ? { items: [] } : {});
    }
    if(p==='/api/v1/auth/session'||p.startsWith('/api/v1/verification/'))return route.fallback();
    if(p==='/api/v1/catalog/filter-options'){
      const kind=u.searchParams.get('kind');
      const count=kind==='teacher'?2:objects.course.length;
      const options=(name)=>count?(name==='category'?categoryFilters():objects[name]).map(item=>({id:item.id,name:item.name,count})):[];
      return fulfill(route,{kind,total:count,departments:options('department'),categories:kind==='course'?options('category'):[],natures:kind==='course'?options('nature'):[]});
    }
    if(p==='/api/v1/catalog/objects'){
      const kind=u.searchParams.get('kind');let items=objects[kind]??[];
      if(kind==='term_course')items=items.filter(item=>(!u.searchParams.get('term_id')||item.term_id===u.searchParams.get('term_id'))&&(!u.searchParams.get('teacher_id')||item.term_id===(u.searchParams.get('teacher_id')==='teacher-a'?'fall':'spring')));
      if(kind==='teacher'&&u.searchParams.get('class_id'))items=[teacher];
      return fulfill(route,{items,next:''});
    }
    if(p==='/api/v1/catalog/directory'){
      const kind=u.searchParams.get('kind'),dep=u.searchParams.get('department_id'),q=(u.searchParams.get('q')??'').toLowerCase();
      const rows=(objects[kind]??[]).filter(()=>!dep||dep==='dept').filter(item=>!q||item.name.toLowerCase().includes(q)).map(object=>({object,...(avatars[object.id]?{avatar_url:avatars[object.id]}:{}),departments:[objects.department[0]],categories:kind==='course'?objects.category:[],review_count:kind==='course'?1:0,recommendation:kind==='course'?'recommended':'unrated',dimensions,heat:1}));
      const facet=(o)=>({id:o.id,name:o.name,count:rows.length,review_count:kind==='course'?rows.length:0});
      return fulfill(route,{items:rows,next:'',total:rows.length,facet_total:rows.length,nature_facets: [], category_facets:kind==='course'?categoryFilters().map(facet):[],department_facets:objects.department.map(facet),generated_at:'2026-11-15T00:00:00Z'});
    }
    if(p==='/api/v1/reviews/summaries'){
      const ids=(u.searchParams.get('ids')??'').split(',').filter(Boolean),kind=u.searchParams.get('kind');
      return fulfill(route,{items:ids.map(id=>({target_id:id,kind,review_count:1,dimensions,recommendation:'recommended',...(kind==='course'&&assessmentMethods.length?{assessment_methods:assessmentMethods}:{}),distribution:Array.from({length:5},()=>({samples:2,weights:[0,0,10,20,0]})),terms:[{term_id:'fall',term_name:'Fall semester',review_count:1,dimensions,recommendation:'recommended'}]})),policy:{status:'Accepted',minimum_samples:3,strongly_recommended_at:4.5,recommended_at:3.5,average_at:2.5},generated_at:'2026-11-15T00:00:00Z'});
    }
    if(/^\/api\/v1\/catalog\/addresses\/[^/]+\/[^/]+$/.test(p)){const [kind,address]=p.split('/').slice(-2).map(decodeURIComponent);const entry=(objects[kind]??[]).find(item=>item.address_id===address||(kind==='course'&&item.former_codes?.includes(address)));return entry?fulfill(route,{object:entry,ids:[entry.id]}):fulfill(route,{code:'not_found'},404);}
    if(p==='/api/v1/catalog/objects/lookup'){const ids=(u.searchParams.get('ids')??'').split(',');const items=Object.values(objects).flat().filter(item=>ids.includes(item.id));return fulfill(route,{items,missing_ids:ids.filter(id=>!items.some(item=>item.id===id))});}
    if(courseMissing && (p==='/api/v1/catalog/objects/course' || p==='/api/v1/catalog/objects/course/summary' || p==='/api/v1/reviews'||p===`/api/v1/reviews/${reviewId}`)) return fulfill(route,{code:'not_found'},404);
    if(/^\/api\/v1\/catalog\/objects\/[^/]+\/summary$/.test(p)){const id=p.split('/').at(-2);const entry=Object.values(objects).flat().find(item=>item.id===id);if(!entry)return fulfill(route,{code:'not_found'},404);return fulfill(route,{object:entry,school,department:entry.kind==='course'?objects.department[0]:null,categories:entry.kind==='course'?objects.category:[],natures:entry.kind==='course'?objects.nature:[],courses: [], teachers: [], course_count:1,teacher_count:entry.kind==='course'?2:1});}
    if(/^\/api\/v1\/catalog\/objects\/[^/]+\/resolution$/.test(p)){const id=decodeURIComponent(p.split('/').at(-2));const entry=Object.values(objects).flat().find(item=>item.id===id);return entry?fulfill(route,{object:entry,ids:[id]}):fulfill(route,{code:'not_found'},404);}
    if(/^\/api\/v1\/catalog\/objects\/[^/]+$/.test(p)){const id=p.split('/').at(-1);const item=Object.values(objects).flat().find(v=>v.id===id);return item?fulfill(route,item):fulfill(route,{code:'not_found'},404);}
    if(p==='/api/v1/catalog/me/enrollments')return fulfill(route,enrollments);
    if(p==='/api/v1/catalog/me/schedule')return fulfill(route,{items:enrollments.filter(row=>row.term_id===u.searchParams.get('term_id')).map(row=>({enrollment:row,course_name:'Test Course',meetings:[{id:`${row.id}-m`,time_text:'Monday 09:00',location:'Room A'}]})),next:''});
    if(p==='/api/v1/reviews/compose'){
      const needsTerm=u.searchParams.get('kind')==='course'&&!u.searchParams.get('term_id');
      return fulfill(route,{allowed:!needsTerm,state:needsTerm?'choose_term':'ready',requirements:[{key:'login',state:'satisfied'},{key:'campus_eligibility',state:'satisfied'},{key:'phone_bound',state:'satisfied'}],terms:u.searchParams.get('kind')==='course'?objects.term.map((term,i)=>({id:term.id,name:term.name,term_order_key:100-i,enrolled:false})):[],teachers:u.searchParams.get('kind')==='course'&&u.searchParams.get('term_id')?[{id:u.searchParams.get('term_id')==='fall'?'teacher-a':'teacher-b',enrolled:false}]:[],identity:'choice',rule_version:'fixture'});
    }
    if(/^\/api\/v1\/reviews\/courses\/[^/]+\/teacher-notes$/.test(p))return fulfill(route,{items:[],can_edit:false,next:''});
    if(p==='/api/v1/reviews/presentation')return fulfill(route,{effective:{school_id:'school',revision:0,rating_texts:{}},configured:null,source:'default'});
    if(p==='/api/v1/reviews/statistics')return fulfill(route,{dimensions,courses:[{course_id:'course',dimensions}],next:'',from:u.searchParams.get('from'),until:u.searchParams.get('until')});
    if(p==='/api/v1/reviews'&&route.request().method()==='GET')return fulfill(route,{items:u.searchParams.get('kind')==='course'?[review]:[],next:''});
    if(p===`/api/v1/reviews/${reviewId}`)return fulfill(route,review);
    if(p==='/api/v1/reviews/me/overview')return fulfill(route,{review_count:0,draft_count:0,pending_courses:{state:'available',reason:'',count:0,items:[]}});
    if(p==='/api/v1/reviews/me/entries')return fulfill(route,{items:[],next:''});
    if(p==='/api/v1/moderation/tasks/page')return fulfill(route,{items:[],next_cursor:''});
    return route.fallback();
  });
}
